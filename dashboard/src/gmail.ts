import { useEffect } from "react";
import type { Draft, State } from "./types";
import { req } from "./api";

/*
 * Links into Gmail. On an iPhone they open the Gmail app itself. Google does not document these links, so there is always a
 * second way: the conversation link opens the exact thread, where the draft is, and the compose link opens a new email with
 * everything filled in. On a computer the ordinary Gmail address opens the exact email.
 */

const iPhone = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
/** The Gmail app is there to open. */
export const gmailApp = iPhone;

let mailbox = "";
/** The address Opus reads, so the app opens the right account when the phone has several. */
export const rememberMailbox = (a: string | null | undefined) => { mailbox = a ?? ""; };

/** The Gmail app numbers a conversation in decimal, where Gmail's own web addresses use hexadecimal. */
export function threadLink(id: string): string | null {
  if (!/^[0-9a-f]{8,16}$/i.test(id)) return null;
  const who = mailbox ? `&account=${encodeURIComponent(mailbox).replace("%40", "@")}` : "";
  return `googlegmail://conversation/?conversationID=thread-f:${BigInt(`0x${id}`)}${who}`;
}

/** A new email in the Gmail app with everything filled in. */
export function composeLink(d: { to: string; subject: string; body: string }): string {
  const q = (v: string) => encodeURIComponent(v.replace(/\r?\n/g, "\r\n"));
  return `googlegmail:///co?to=${q(d.to)}&subject=${q(d.subject)}&body=${q(d.body)}`;
}

/** Turns a mail.google.com link into one for the app when you are on an iPhone, and leaves it alone everywhere else. */
export function gmailHref(url: string): string {
  const id = /^https:\/\/mail\.google\.com\/.*#(?:all|inbox)\/([0-9a-f]+)$/i.exec(url)?.[1];
  return (iPhone() && id && threadLink(id)) || url;
}
/** For an <a>: a new tab for the website, and no tab for the app, which would leave an empty one behind. */
export const gmailLink = (url: string) => { const href = gmailHref(url); return href === url ? { href, target: "_blank", rel: "noreferrer" } : { href }; };

/** Where a draft opens: a reply inside its conversation, a new email as a filled-in message, or the website on a computer. */
export function draftLink(d: Draft, now: { to: string; subject: string; body: string }): string | null {
  if (!iPhone()) return d.viewUrl;
  return (d.kind === "reply" && d.gmail?.thread && threadLink(d.gmail.thread)) || composeLink(now);
}

/** Follows a link as if you had tapped it. */
export function follow(href: string, tab?: Window | null) {
  if (tab) { tab.opener = null; tab.location.href = href; return; }
  const a = document.createElement("a");
  a.href = href;
  document.body.append(a); a.click(); a.remove();
}

// ---- noticing what you did there ----

const KEY = "opus-in-gmail";
/** Remembers which draft you took to Gmail. An iPhone may start Opus again when you come back, so it is kept on the device. */
export const tookToGmail = (id: number) => { try { localStorage.setItem(KEY, JSON.stringify({ id, at: Date.now() })); } catch { /* the regular mail check finds it instead */ } };
const taken = (): number | null => {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "null") as { id?: number; at?: number } | null;
    if (v && typeof v.id === "number" && Date.now() - (v.at ?? 0) < 86_400_000) return v.id;
    localStorage.removeItem(KEY);
  } catch { /* nothing kept */ }
  return null;
};

/** When you come back from Gmail, asks what happened to the draft you took there, so your list is right straight away. */
export function useBackFromGmail(live: boolean, onState: (s: State) => void, say: (m: string) => void) {
  useEffect(() => {
    if (!live) return;
    let asking = false, again: ReturnType<typeof setTimeout> | undefined;
    const back = async (tries = 0) => {
      clearTimeout(again);
      const id = taken();
      if (id === null || asking || document.visibilityState !== "visible") return;
      asking = true;
      try {
        const s = await req("POST", `drafts/${id}/check`);
        onState(s);
        if (!s.drafts.some((d) => d.id === id)) { try { localStorage.removeItem(KEY); } catch { /* fine */ } say("Sent from Gmail. It is off your list."); }
        else if (tries < 2) again = setTimeout(() => void back(tries + 1), tries ? 25_000 : 8_000); // Gmail holds an email for a few seconds so you can undo it
      } catch { /* the regular mail check finds it instead */ }
      asking = false;
    };
    const shown = () => void back();
    shown();
    document.addEventListener("visibilitychange", shown);
    window.addEventListener("pageshow", shown);
    return () => { clearTimeout(again); document.removeEventListener("visibilitychange", shown); window.removeEventListener("pageshow", shown); };
  }, [live]); // eslint-disable-line react-hooks/exhaustive-deps
}
