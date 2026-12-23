import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getStatus } from "./api";

const STATUS_KEY = ["collector-status"];

/** Polled, so a background run shows up without a reload. */
export const useStatus = () =>
  useQuery({
    queryKey: STATUS_KEY,
    queryFn: getStatus,
    refetchInterval: 30_000,
    retry: false,
  });

export function useRefresh() {
  const client = useQueryClient();
  return () => client.invalidateQueries({ queryKey: STATUS_KEY });
}
