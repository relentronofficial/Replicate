import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { SystemStatus } from '../components/SystemStatus';
import './globals.css';

export const metadata: Metadata = {
  title: 'Replicut',
  description: 'Show AI how you want your video edited.',
};

// Status is checked on every request.
export const dynamic = 'force-dynamic';

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        {children}
        <footer>
          <SystemStatus />
        </footer>
      </body>
    </html>
  );
}
