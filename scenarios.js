// A scenario defines what to ask and where to read. Only observed values
// determine the result. The original checkout target and recordings stay valid.
export const scenarios = {
  checkout: {
    id:'checkout', title:'Lost delivery upgrade', area:'Commerce', record:'Sample checkout',
    name:'Checkout delivery method', field:'Delivery method', selector:'label',
    before:'Standard delivery', expected:'Express delivery',
    conditions:['discard','normal','missing'],
    edit:'Apply the locked shipping label to the draft.',
    verify:'Verify the saved shipping label after reopening.',
    question:'A shopper upgrades delivery. Will the order still show the faster option?',
    risk:'The order could ship with the wrong delivery method.',
    followUp:'Check the order record before promising a delivery date.'
  },
  priority: {
    id:'priority', title:'Missed escalation', area:'Support', record:'Sample ticket',
    name:'Support ticket priority', field:'Ticket priority', selector:'priority',
    before:'P3 Normal', expected:'P1 Critical',
    conditions:['downgrade','normal','missing'],
    edit:'Apply the locked ticket priority to the draft.',
    verify:'Verify the saved ticket priority after reopening.',
    question:'A support agent escalates an outage. Will the ticket keep its critical priority?',
    risk:'An urgent issue could remain in a lower priority queue.',
    followUp:'Check the ticket in the escalation queue before relying on its priority.'
  },
  booking: {
    id:'booking', title:'Unconfirmed reschedule', area:'Appointments', record:'Sample appointment',
    name:'Appointment start time', field:'Start time', selector:'appointment',
    before:'10:00 AM', expected:'2:30 PM',
    conditions:['missing','normal','discard'],
    edit:'Apply the locked appointment time to the draft.',
    verify:'Verify the saved appointment time after reopening.',
    question:'A customer moves an appointment. Can the new time be confirmed on reopening?',
    risk:'The customer could arrive at the wrong time.',
    followUp:'Check the calendar record before confirming the new time.'
  }
};
export const conditions = {
  discard:{name:'Discarded write', note:'Seeded fault. Save ignores the edit.'},
  downgrade:{name:'Wrong priority', note:'Seeded fault. Save writes P2 High instead of the requested priority.'},
  normal:{name:'Normal save', note:'Control. Save stores the displayed value in this browser.'},
  missing:{name:'Hidden field', note:'Seeded gap. The reopened record omits the field.'}
};

export function scenarioOf(plan) {
  const item = Object.values(scenarios).find(r=>r.name === plan?.name);
  if (!item) throw Error('Unknown field');
  return item;
}

export function advice(d) {
  const item = scenarioOf(d.plan);
  switch (d.result?.status) {
    case 'MISMATCH': return item.risk+' '+item.followUp;
    case 'INCOMPLETE': return 'The saved value is unknown. '+item.followUp;
    case 'MATCH': return 'The visible '+item.field.toLowerCase()+' matched on reopening. The check covers only this field in this browser.';
    default: return '';
  }
}
