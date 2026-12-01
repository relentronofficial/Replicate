import { Processing } from '../../../components/Processing';

export default async function GenerationPage({ params }: { params: Promise<{ gid: string }> }) {
  const { gid } = await params;
  return <Processing generationId={gid} />;
}
