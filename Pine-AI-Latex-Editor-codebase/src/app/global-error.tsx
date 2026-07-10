"use client";

export default function GlobalError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <html lang="en">
      <body className="flex min-h-screen items-center justify-center bg-background p-6 text-foreground">
        <main className="max-w-md text-center">
          <h1 className="text-2xl font-semibold">Pine hit an unexpected error</h1>
          <p className="mt-2 text-sm text-muted-foreground">Your project files remain on this computer.</p>
          <button className="mt-5 rounded-md bg-primary px-4 py-2 text-sm text-primary-foreground" onClick={reset}>
            Try again
          </button>
        </main>
      </body>
    </html>
  );
}
