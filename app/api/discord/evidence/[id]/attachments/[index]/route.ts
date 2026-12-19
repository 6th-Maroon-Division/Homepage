import { evidenceAttachment } from '@/lib/api/discord/evidence';

export async function GET(request: Request, { params }: { params: Promise<{ id: string; index: string }> }) {
  const { id, index } = await params;
  return evidenceAttachment(request, id, index);
}
