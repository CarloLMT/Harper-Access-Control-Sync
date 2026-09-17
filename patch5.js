const fs = require('fs');
const file = 'artifacts/resident-portal/src/pages/east-gate-catch-up.tsx';
let content = fs.readFileSync(file, 'utf8');

content = content.replace(
  'import { Info, Play, CheckSquare, Search, RefreshCw, StopCircle, AlertTriangle } from "lucide-react";',
  'import { Info, Play, CheckSquare, Search, RefreshCw, StopCircle, AlertTriangle, AlertCircle } from "lucide-react";'
);

content = content.replace(
  'const { data: batches } = useListSyncBatches({\n    query: {\n      refetchInterval: 60_000,\n      staleTime: 30_000,\n    }\n  });',
  'const { data: batches } = useListSyncBatches({\n    query: {\n      queryKey: getListSyncBatchesQueryKey(),\n      refetchInterval: 60_000,\n      staleTime: 30_000,\n    }\n  });'
);

fs.writeFileSync(file, content);
