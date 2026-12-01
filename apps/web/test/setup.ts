import { vi } from 'vitest';

// Components use the App Router; tests render them outside Next.js.
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
