import { adoptReference, adoptReferenceSchema } from "@/lib/admin";
import { handle, parseJson } from "@/lib/api";

export async function POST(req: Request) {
  return handle(req, async (user) => adoptReference(user, await parseJson(req, adoptReferenceSchema)));
}
