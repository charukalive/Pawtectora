const fs = require('fs');
const b64 = fs.readFileSync('web/assets/logo.png').toString('base64');
const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 538 464" width="538" height="464">
  <image xlink:href="data:image/png;base64,${b64}" href="data:image/png;base64,${b64}" x="0" y="0" width="538" height="464" preserveAspectRatio="xMidYMid meet" />
</svg>
`;
fs.writeFileSync('web/assets/logo.svg', svg, 'utf8');
console.log('web/assets/logo.svg written successfully! Size:', svg.length);
