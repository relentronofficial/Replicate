import { getApiHealth, type Check } from '../lib/api-health';

function Status({ label, value }: { label: string; value: Check }) {
  return (
    <li>
      {label}: <strong data-testid={`status-${label.toLowerCase()}`}>{value}</strong>
    </li>
  );
}

/** Server-rendered api and database status, shown in the footer. */
export async function SystemStatus() {
  const health = await getApiHealth(process.env['API_INTERNAL_URL'] ?? 'http://localhost:4000');
  return (
    <ul className="status" aria-label="System status">
      <Status label="API" value={health.api} />
      <Status label="Database" value={health.db} />
    </ul>
  );
}
