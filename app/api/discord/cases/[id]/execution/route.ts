import { execution } from '@/lib/api/discord/execution';
export async function POST(request:Request,{params}:{params:Promise<{id:string}>}) {
  return execution(request,(await params).id);
}
