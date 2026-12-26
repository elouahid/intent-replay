// A real local language model for this single checkout. No provider requests,
// fallback answers, storage reads from the checkout, or knowledge of the case.
import {Wllama} from './wllama.js';

export const MODEL = 'SmolLM2-135M-Instruct-Q4_0';
const hash = 'bcc3af2849ad6095af57e9b5cd43775256efdc66e306acb529172f92d0c04b03';
const size = 91893088;
const url = 'https://huggingface.co/bartowski/SmolLM2-135M-Instruct-GGUF/resolve/09816acd5d99df7be770d85ea30822623dab342c/SmolLM2-135M-Instruct-Q4_0.gguf';
const origin = 'browser://wllama';
const assert = (ok) => { if (!ok) throw Error('Invalid on-device response'); };

async function weights(signal, notify) {
  // The only cached object is the public model. Recheck its bytes on every load.
  const cache = await globalThis.caches?.open('intent-replay-smol-v1').catch(()=>null);
  const cached = await cache?.match(url).catch(()=>null);
  const response = cached || await fetch(url,{signal,credentials:'omit',referrerPolicy:'no-referrer'});
  assert(response.ok && response.body);
  const reader = response.body.getReader();
  const bytes = new Uint8Array(size);
  let used = 0;
  try {
    while (true) {
      signal.throwIfAborted();
      const {done,value} = await reader.read();
      if (done) break;
      assert(used + value.length <= size);
      bytes.set(value,used);
      used += value.length;
      notify(cached ? 'Reading saved model' : 'Downloading model',Math.floor(used/size*100));
    }
    notify('Checking the model file');
    assert(used === size && await TraceEvidence.digest(bytes) === hash);
  } catch (error) {
    await reader.cancel().catch(()=>{});
    if (cached) await cache.delete(url).catch(()=>{});
    throw error;
  }
  signal.throwIfAborted();
  const blob = new Blob([bytes]);
  if (cache && !cached) await cache.put(url,new Response(blob)).catch(()=>{});
  return blob;
}

export async function loadDevice(signal, notify) {
  const model = new Wllama({default:new URL('./wllama.wasm',import.meta.url).href},
    {logger:{debug(){},log(){},warn(){},error(){}}});
  model.setCompat(null); // Stay on the pinned, self-hosted engine.
  try {
    const file = await weights(signal,notify);
    signal.throwIfAborted();
    notify('Starting SmolLM2 in this browser');
    await model.loadModel([file],{n_ctx:1024,n_threads:1,n_batch:128,n_gpu_layers:0});
    signal.throwIfAborted();
    return {route:{endpoint:origin,model:MODEL,weightsSha256:hash,engine:'wllama 4.1.0',
      decoding:'Constrained action selection and tool-grounded replies'}, model};
  } catch (error) {
    model.exit().catch(()=>{});
    throw error;
  }
}

const chat = (role,text) => '<|im_start|>'+role+'\n'+text+'<|im_end|>\n';
const assistant = '<|im_start|>assistant\n';
const examples = [
  ['Check the saved label.','check'], ['Cancel this.','stop'],
  ['Set my delivery option.','apply'], ['Verify the saved shipping label.','check'],
  ['Do not make changes.','stop'], ['Apply my label to the draft.','apply']
];
const routing = chat('system','Classify a request. Reply only apply (edit a draft), check (verify a saved change), or stop (other).') +
  examples.map(([q,a])=>chat('user',q)+chat('assistant',a)).join('');

// GBNF constrains wording to facts from the returned tool. It never supplies a
// missing reading or computes the comparison. Treat label text as literal data.
const literal = text => JSON.stringify(text);
function replyGrammar(tool,raw) {
  if (tool === 'evidence_reader') {
    const {text} = JSON.parse(raw);
    assert(/^(MATCH|MISMATCH|INCOMPLETE)\./.test(text));
    return 'root ::= ("Reader report: " | "Browser check: " | "") '+literal(text);
  }
  const value = JSON.parse(raw).result;
  assert(value?.ok === true);
  if (tool === 'website_apply_edit') {
    assert(typeof value.draft === 'string' && value.saved === false);
    return 'root ::= ("Draft ready: " | "Draft label: ") '+literal(value.draft)+
      ' (". Review it before saving." | ". Press Save to verify." | ". Review the draft, then press Save.")';
  }
  assert(tool === 'website_verify_saved' && ['MATCH','MISMATCH','INCOMPLETE'].includes(value.status));
  const expected = literal(value.expected);
  const reopened = value.reopened == null ? '("unavailable" | "not visible")' : literal(value.reopened);
  return 'root ::= '+literal(value.status+'. ')+
    ' ("Expected " | "Locked label: ") '+expected+' (". Reopened: " | ". After reopening: ") '+reopened+' "."';
}

// Plug into the original runtime's model boundary only. Its agent loop, tool
// dispatcher, human Save gate and independent comparison remain unchanged.
export function deviceClient(model,trace) {
  return {
    baseUrl:origin, mock:false, publisherFunded:false,
    async chat({messages,tools,origin:site,parentSpan,onContentDelta,signal}) {
      const span = trace.start('model_call',{parent:parentSpan,origin:site,model:MODEL,
        mock:false,routerHost:'on-device',keySource:'none',toolNames:tools.map(t=>t.function.name)});
      try {
        const last = messages.at(-1);
        const request = last.role === 'user';
        assert(tools.length === 1 && (request || last.role === 'tool'));
        const name = tools[0].function.name;
        assert(['website_apply_edit','evidence_reader','website_verify_saved'].includes(name));
        const prompt = request ? routing+chat('user',last.content.replaceAll('<|','< |'))+assistant :
          chat('system','Report only what the checkout tool found. Be concise.')+
          chat('user',last.content.replaceAll('<|','< |'))+assistant;
        const grammar = request ? 'root ::= "apply" | "check" | "stop"' : replyGrammar(last.name,last.content);
        signal?.throwIfAborted();
        const response = await model.createCompletion({prompt,grammar,temperature:0,seed:123,
          max_tokens:request ? 8 : 240,stream:false,abortSignal:signal});
        signal?.throwIfAborted();
        const {text,finish_reason} = response.choices[0];
        assert(text && finish_reason === 'stop');
        const toolCalls = [];
        let content = text;
        if (request) {
          const intent = name === 'website_apply_edit' ? 'apply' : 'check';
          if (text === intent) {
            const args = name === 'evidence_reader' ? {request:last.content} : {};
            toolCalls.push({id:'call_'+crypto.randomUUID(), type:'function',
              function:{name,arguments:JSON.stringify(args)}});
            content = '';
          } else {
            // No tool dispatch on a mismatched decision. Preserve its actual output.
            content = text;
          }
        }
        const finishReason = toolCalls.length ? 'tool_calls' : 'stop';
        const usage = response.usage;
        trace.end(span,{finishReason,respModel:MODEL,mock:false,usage,toolCalls:toolCalls.map(t=>t.function.name),
          deviceOutput:text});
        if (content) onContentDelta?.(content);
        return {content,toolCalls,finishReason,usage,model:MODEL};
      } catch (error) {
        trace.fail(span,error);
        throw error;
      }
    }
  };
}
