const fs = require('fs');
const file = 'artifacts/resident-portal/src/pages/east-gate-catch-up.tsx';
let content = fs.readFileSync(file, 'utf8');

content = content.replace(
  'import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";',
  'import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";'
);

content = content.replace(
  'query: {',
  'query: {\n      queryKey: getGetEastGateCatchUpQueryKey(),'
);

fs.writeFileSync(file, content);
