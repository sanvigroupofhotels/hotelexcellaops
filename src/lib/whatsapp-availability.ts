export const AVAILABILITY_TIMEOUT_MS = 10_000;

// Bound both SSR preload and client refresh; late responses cannot replace newer queries.
export async function withAvailabilityTimeout<T>(request: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      request,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Availability is taking too long. Please retry.")), AVAILABILITY_TIMEOUT_MS);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}