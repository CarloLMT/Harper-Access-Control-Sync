const fs = require('fs');
const file = 'artifacts/resident-portal/src/pages/east-gate-catch-up.tsx';
let content = fs.readFileSync(file, 'utf8');
content = content.replace(
  'import { useGetEastGateCatchUp, getGetEastGateCatchUpQueryKey, useListSyncBatches, EastGateCatchUpResident } from "@workspace/api-client-react";',
  'import { useGetEastGateCatchUp, getGetEastGateCatchUpQueryKey, useListSyncBatches, getListSyncBatchesQueryKey, EastGateCatchUpResident } from "@workspace/api-client-react";'
);
content = content.replace(
  'queryClient.invalidateQueries({ queryKey: ["sync-batches"] }); // wait, useListSyncBatches key is different',
  'queryClient.invalidateQueries({ queryKey: getListSyncBatchesQueryKey() });'
);
fs.writeFileSync(file, content);
