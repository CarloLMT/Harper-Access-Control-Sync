const fs = require('fs');
const file = 'artifacts/resident-portal/src/pages/east-gate-catch-up.tsx';
let content = fs.readFileSync(file, 'utf8');

content = content.replace(
  'import { useGetEastGateCatchUp, getGetEastGateCatchUpQueryKey, useListSyncBatches, getListSyncBatchesQueryKey, EastGateCatchUpResident } from "@workspace/api-client-react";',
  'import { useGetEastGateCatchUp, getGetEastGateCatchUpQueryKey, useListSyncBatches, getListSyncBatchesQueryKey, EastGateCatchUpResident, getListResidentsQueryKey, getGetSyncStatusQueryKey } from "@workspace/api-client-react";'
);

content = content.replace(
  'queryClient.invalidateQueries({ queryKey: getListSyncBatchesQueryKey() });',
  'queryClient.invalidateQueries({ queryKey: getListSyncBatchesQueryKey() });\n    queryClient.invalidateQueries({ queryKey: getListResidentsQueryKey() });\n    queryClient.invalidateQueries({ queryKey: getGetSyncStatusQueryKey() });'
);

fs.writeFileSync(file, content);
