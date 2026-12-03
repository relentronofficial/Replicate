import { PROGRESS_CHANNEL } from '@replicut/queue';
import { ProgressEvent } from '@replicut/schemas';
import pg from 'pg';

type Listener = (event: ProgressEvent) => void;

/**
 * One LISTEN connection for the whole api process, fanning job_progress notifications out to the
 * SSE streams of each generation (PRD 5.2). Reconnects if the connection drops.
 */
export class ProgressHub {
  private client: pg.Client | null = null;
  private readonly listeners = new Map<string, Set<Listener>>();
  private stopped = false;

  constructor(
    private readonly connectionString: string,
    private readonly log: (msg: string) => void = () => {},
  ) {}

  async start(): Promise<void> {
    const client = new pg.Client({ connectionString: this.connectionString });
    client.on('notification', (msg) => this.dispatch(msg.payload));
    client.on('error', (err) => {
      this.log(`progress listener error: ${err.message}`);
      this.reconnect(client);
    });
    client.on('end', () => this.reconnect(client));
    await client.connect();
    await client.query(`LISTEN ${PROGRESS_CHANNEL}`);
    this.client = client;
  }

  /** Subscribes to one generation's events; returns the unsubscribe function. */
  subscribe(generationId: string, listener: Listener): () => void {
    let set = this.listeners.get(generationId);
    if (!set) {
      set = new Set();
      this.listeners.set(generationId, set);
    }
    set.add(listener);
    return () => {
      set.delete(listener);
      if (set.size === 0) this.listeners.delete(generationId);
    };
  }

  async stop(): Promise<void> {
    this.stopped = true;
    await this.client?.end();
  }

  private dispatch(payload: string | undefined): void {
    const parsed = ProgressEvent.safeParse(JSON.parse(payload ?? 'null'));
    if (!parsed.success) {
      this.log('ignoring malformed progress notification');
      return;
    }
    for (const listener of this.listeners.get(parsed.data.generationId) ?? [])
      listener(parsed.data);
  }

  private reconnect(old: pg.Client): void {
    if (this.stopped || this.client !== old) return;
    this.client = null;
    const retry = () => {
      if (this.stopped) return;
      this.start().catch(() => setTimeout(retry, 1000));
    };
    setTimeout(retry, 1000);
  }
}
