import { handle, parseJson } from "@/lib/api";
import { poolNotInUseSchema, setPoolNotInUse } from "@/lib/dosing";

export async function POST(req: Request) {
  return handle(req, async (user) => setPoolNotInUse(user, await parseJson(req, poolNotInUseSchema)));
}
