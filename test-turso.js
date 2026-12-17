import { createClient } from '@libsql/client';

const client = createClient({
  url: 'libsql://promanager-markfrancois.aws-eu-central-1.turso.io',
  authToken: 'eyJhbGciOiJFZERTQSIsInR5cCI6IkpXVCJ9.eyJhIjoicnciLCJpYXQiOjE3OTc1MDA3MTEsImlkIjoiMDFhMjgzNjMtMzUwMS03OGI0LTg1ZTUtZmRlODg1YTZhZmY0Iiwia2lkIjoiTWNkbDhUNV90RHdUeFpZMC1OVHZ0UURBSHFFWFc3b3J3Q2Z5OG1qVHlPayIsInJpZCI6IjVkYmU0YTA3LTFkMjMtNDJjYy1iNzA4LTA0OWQ5ZmUzZjkwNSJ9.erImanWlhb_KP0yADwAl2SLKqas2aUYQPgVdJuBM--AAO3E2lKTT7OPdkYEHlr_69kkxYOGC-LbxgkCaURmEDQ'
});

const result = await client.execute('SELECT 1 AS test');
console.log('Forbindelse OK!', result.rows);