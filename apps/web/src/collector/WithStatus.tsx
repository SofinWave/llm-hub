import type { ReactNode } from "react";
import { ErrorBanner } from "@/components/ErrorBanner";
import { Skeleton } from "@/components/ui/skeleton";
import type { CollectorStatus } from "./api";
import { useStatus } from "./status";

/** Renders `children` once the status is loaded, with any error above it. */
export function WithStatus({
  children,
}: {
  children: (status: CollectorStatus) => ReactNode;
}) {
  const status = useStatus();
  return (
    <>
      {status.error && (
        <ErrorBanner
          error={status.error}
          onRetry={() => void status.refetch()}
        />
      )}
      {status.data
        ? children(status.data)
        : status.isPending && <Skeleton className="h-64 w-full" />}
    </>
  );
}
