// Synthetic fixtures shared by the standalone Kit and e2e/sdk80-contracts.mjs.
export const sampleSet80 = [
  'platform-tasks','platform-diary','fullstack-guide','app-guide','app-service','game-diary',
  'app-support','app-tournament',
];
const support = { topic:'Оплата / Payment',details:'Fixture note',attachment:'' };
const tournament = {nickname:'Player-03',division:'Командная / Team',players:'3',accepted:'true'};
// A static, one-pixel, 8-bit RGBA image with no metadata.
const pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgDZ39HwADTQH139zxSAAAAABJRU5ErkJggg==';
export const formsCases80 = [
  ['support',true,support], ['support',true,{...support,attachment:pixel}],
  ['support',false,{...support,attachment:'invalid'}], ['support',false,{...support,details:'\n'}],
  ['support',false,{...support,details:'x'.repeat(257)}], ['support',false,{...support,topic:'invalid'}],
  ['support',false,{...support,extra:'ignored?'}], ['support',false,{topic:support.topic,details:'missing field'}],
  ['tournament',true,tournament], ['tournament',true,{...tournament,players:'999999999'}],
  ['tournament',true,{...tournament,players:'-999999999'}],
  ['tournament',false,{...tournament,players:'1000000000'}], ['tournament',false,{...tournament,players:'03'}],
  ['tournament',false,{...tournament,players:'-0'}], ['tournament',false,{...tournament,accepted:'false'}],
  ['tournament',false,{...tournament,nickname:'\u202e'}],
];
export const lookupCases80 = [
  [true,['device'],{status:'ok',message:'fixture',extra:'redacted'}],
  [false,['device'],{status:'ok'}], [false,[],{status:'ok',message:'fixture'}],
  [false,[1],{status:'ok',message:'fixture'}], [false,['device'],{status:'ok',message:'x'.repeat(257)}],
  [false,['domain\n'],{status:'ok',message:'fixture'}],
];
