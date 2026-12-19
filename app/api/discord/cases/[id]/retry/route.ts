import { retryCase } from '@/lib/api/discord/case-retry';
export async function POST(request:Request,{params}:{params:Promise<{id:string}>}) {
  return retryCase(request,(await params).id);
}
