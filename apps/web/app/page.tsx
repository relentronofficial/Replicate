import { getApiHealth, type Check } from '../lib/api-health';

// Check the api on every request, not at build time.
export const dynamic = 'force-dynamic';

function Status({ label, value }: { label: string; value: Check }) {
  return (
    <li>
      {label}: <strong data-testid={`status-${label.toLowerCase()}`}>{value}</strong>
    </li>
  );
}

export default async function Home() {
  const health = await getApiHealth(process.env['API_INTERNAL_URL'] ?? 'http://localhost:4000');
  return (
    <main>
      <h1>Replicut</h1>
      <p>Reference video kudunga. Ungal video-va adhe vibe-la AI edit pannidum.</p>
      <h2>System status</h2>
      <ul>
        <Status label="API" value={health.api} />
        <Status label="Database" value={health.db} />
      </ul>
    </main>
  );
}
