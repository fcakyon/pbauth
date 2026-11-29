import { ClientResponseError } from "pocketbase";

/** errorMessage reads the most specific message a PocketBase or plain error carries. */
export function errorMessage(error: unknown): string {
  if (error instanceof ClientResponseError) {
    const fields = Object.values((error.response?.data ?? {}) as Record<string, { message?: unknown }>);
    const field = fields.find((value) => typeof value?.message === "string");
    const top = error.response?.message;
    return (field?.message as string | undefined) ?? (typeof top === "string" && top ? top : error.message);
  }
  return error instanceof Error ? error.message : String(error);
}

/** fieldCode returns the validation code PocketBase reported for one field, such as "validation_not_unique". */
export const fieldCode = (error: unknown, field: string): string | undefined =>
  error instanceof ClientResponseError
    ? ((error.response?.data as Record<string, { code?: string }> | undefined)?.[field]?.code ?? undefined)
    : undefined;
