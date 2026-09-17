const fs = require('fs');
const file = 'artifacts/resident-portal/src/pages/east-gate-catch-up.tsx';
let content = fs.readFileSync(file, 'utf8');

content = content.replace(
  'disabled={selectedIds.size >= 5 || readyRows.length === 0 || jobActive}',
  'disabled={selectedIds.size >= 5 || readyRows.length === 0 || jobActive || progressUnavailable || isError || isLoading}'
);

content = content.replace(
  'disabled={selectedIds.size === 0 || jobActive}',
  'disabled={selectedIds.size === 0 || jobActive || progressUnavailable || isError || isLoading}'
);

fs.writeFileSync(file, content);
