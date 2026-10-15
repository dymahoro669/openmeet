// The `commands` array lives in manifest.json; render it to show the
// declaration is honoured by the module system.
const COMMANDS = [
  'Caption_CallFuncGetCaptionInfo',
  'Caption_CallFuncGetCaptionCount',
  'Caption_CallFuncControlShow',
  'Caption_EventCaptionWholeClick',
];

const list = document.getElementById('commands');
for (const command of COMMANDS) {
  const li = document.createElement('li');
  li.textContent = command;
  list.append(li);
}

document.getElementById('back').addEventListener('click', () => {
  window.native.openPage('openmeet://page/welcome');
});
