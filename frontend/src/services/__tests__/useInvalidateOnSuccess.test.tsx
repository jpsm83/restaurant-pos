import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { useInvalidateOnSuccess } from "../useInvalidateOnSuccess";

describe("useInvalidateOnSuccess", () => {
  it("returns an onSuccess that invalidates exactly the given query key", () => {
    const queryClient = new QueryClient();
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client: queryClient }, children);

    const queryKey = ["goods", "business", "b-1"];
    const { result } = renderHook(() => useInvalidateOnSuccess(queryKey), {
      wrapper,
    });

    expect(result.current.onSuccess).toBeTypeOf("function");

    act(() => {
      result.current.onSuccess();
    });

    expect(invalidateSpy).toHaveBeenCalledTimes(1);
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey });
  });

  it("tracks the latest query key across re-renders", () => {
    const queryClient = new QueryClient();
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client: queryClient }, children);

    const firstKey = ["salesPoints", "business", "b-1"];
    const { result, rerender } = renderHook(
      ({ queryKey }) => useInvalidateOnSuccess(queryKey),
      { wrapper, initialProps: { queryKey: firstKey } },
    );

    act(() => {
      result.current.onSuccess();
    });
    expect(invalidateSpy).toHaveBeenLastCalledWith({ queryKey: firstKey });

    const secondKey = ["choiceGroups", "business", "b-1"];
    rerender({ queryKey: secondKey });

    act(() => {
      result.current.onSuccess();
    });
    expect(invalidateSpy).toHaveBeenLastCalledWith({ queryKey: secondKey });
  });
});
