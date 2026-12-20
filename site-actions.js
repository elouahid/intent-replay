// The runtime loads these operations from the public manifest. No action can save.
import { applyEdit, verifySaved } from './case.js';

export function registerActions(actions) {
  for (const [name, description, effect, execute] of [
    ['apply_edit', 'Apply the locked label to the reversible draft. The visitor saves separately.', 'write', applyEdit],
    ['verify_saved', 'Read the saved label in a reopened document and compare it with the locked expectation.', 'read', verifySaved],
  ]) {
    actions.register({name, description, effect, execute,
      inputSchema: {type: 'object', properties: {}, additionalProperties: false}});
  }
}
