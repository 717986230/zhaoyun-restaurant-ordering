import { useCallback, useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ApiCustomer, CustomerRegisterCommand, CustomerUpdateCommand } from "@zhaoyun/contracts";
import { ApiError } from "@zhaoyun/api-client";
import { customerToken, restaurantApi, setCustomerToken } from "../../app/api";
import { forgetEntrances } from "./MemberEntrance";
import { primeAudio } from "./useTierEntry";

export interface CustomerAccount {
  signedIn: boolean;
  customer: ApiCustomer | null;
  favorites: string[];
  signIn: (login: string | { email?: string; phone?: string }, password: string) => Promise<void>;
  register: (command: CustomerRegisterCommand) => Promise<void>;
  signOut: () => Promise<void>;
  toggleFavorite: (productId: string) => Promise<void>;
  update: (command: CustomerUpdateCommand) => Promise<void>;
  remove: (password: string) => Promise<void>;
  /** After an order or a payment: the points may have changed. */
  refresh: () => void;
  /** The points just given for signing up from a table's code (0: none), to say so once. */
  signupBonus: number;
  /** How that bonus came: at sign-up, on proving the email address, or on a later sign-in. */
  bonusKind: "register" | "verify" | "later";
  /** The device's share of sign-up points was used up today: they come on a later sign-in. */
  signupLimited: boolean;
  requestEmailCode: (language?: string) => Promise<{ sentTo: string; retryAfter: number }>;
  /** Proves the address; true when the sign-up points came with it. */
  verifyEmail: (code: string) => Promise<boolean>;
}

const KEY = ["customer"] as const;
export const CUSTOMER_SYNC_EVENT = "zy-customer-changed";

export function broadcastCustomerChange(): void {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(CUSTOMER_SYNC_EVENT));
}

/**
 * The signed-in guest (shared/customer.mjs): their account, favourites and
 * points. The session token lives on the phone (app/api.ts) and goes with
 * every request; a token the server no longer knows — expired, signed out
 * elsewhere, the password reset at the counter — signs the phone out.
 */
export function useCustomer(enabled: boolean): CustomerAccount {
  const queryClient = useQueryClient();
  const [token, setToken] = useState(customerToken);
  const [signupBonus, setSignupBonus] = useState(0);
  const [bonusKind, setBonusKind] = useState<"register" | "verify" | "later">("register");
  const [signupLimited, setSignupLimited] = useState(false);
  const remember = useCallback((next: string | null) => {
    setCustomerToken(next);
    setToken(next ?? "");
    if (!next) queryClient.removeQueries({ queryKey: KEY });
    broadcastCustomerChange();
  }, [queryClient]);

  useEffect(() => {
    const sync = () => {
      const current = customerToken();
      setToken(current);
      if (!current) queryClient.removeQueries({ queryKey: KEY });
      else void queryClient.invalidateQueries({ queryKey: KEY });
    };
    window.addEventListener(CUSTOMER_SYNC_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(CUSTOMER_SYNC_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, [queryClient]);

  const profile = useQuery({
    queryKey: [...KEY, token],
    enabled: enabled && Boolean(token),
    retry: false,
    queryFn: async () => {
      try {
        return await restaurantApi.customer();
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) remember(null);
        throw error;
      }
    }
  });

  const set = (data: { customer: ApiCustomer; favorites: string[] }) => queryClient.setQueryData([...KEY, customerToken()], data);

  return {
    signedIn: Boolean(token && profile.data),
    customer: profile.data?.customer ?? null,
    favorites: profile.data?.favorites ?? [],
    signupBonus,
    bonusKind,
    signupLimited,
    requestEmailCode: (language) => restaurantApi.requestEmailCode(language),
    async verifyEmail(code) {
      const done = await restaurantApi.verifyEmail(code);
      if (profile.data) set({ ...profile.data, customer: done.customer });
      setSignupLimited(Boolean(done.signupBonusLimited));
      if (done.signupBonus) { setSignupBonus(done.signupBonusPoints ?? 0); setBonusKind("verify"); }
      return Boolean(done.signupBonus);
    },
    async signIn(email, password) {
      primeAudio();
      const session = await restaurantApi.signInCustomer(email, password);
      // Points held back at sign-up (the device's daily share) can arrive on a later sign-in.
      setSignupBonus(session.signupBonus ? session.signupBonusPoints ?? 0 : 0);
      setBonusKind("later");
      setSignupLimited(Boolean(session.signupBonusLimited));
      remember(session.token);
    },
    async register(command) {
      primeAudio();
      const session = await restaurantApi.registerCustomer(command);
      setSignupBonus(session.signupBonus ? session.customer.points : 0);
      setBonusKind("register");
      setSignupLimited(Boolean(session.signupBonusLimited));
      remember(session.token);
    },
    async signOut() {
      await restaurantApi.signOutCustomer().catch(() => undefined);
      setSignupBonus(0);
      setBonusKind("register");
      setSignupLimited(false);
      forgetEntrances();
      remember(null);
    },
    async toggleFavorite(productId) {
      const on = !(profile.data?.favorites ?? []).includes(productId);
      const { favorites } = await restaurantApi.setFavorite(productId, on);
      if (profile.data) set({ ...profile.data, favorites });
    },
    async update(command) {
      const updated = await restaurantApi.updateCustomer(command);
      // A new password ended every session, this phone's with a fresh one.
      if (updated.token) remember(updated.token);
      if (profile.data) set({ ...profile.data, customer: updated.customer });
    },
    async remove(password) {
      await restaurantApi.deleteCustomer(password);
      remember(null);
    },
    refresh() {
      void queryClient.invalidateQueries({ queryKey: KEY });
      broadcastCustomerChange();
    }
  };
}
