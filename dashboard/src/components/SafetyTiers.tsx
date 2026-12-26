const TIERS = [
  { title: "Does on its own", items: ["Reads and sorts your inbox, and writes reply drafts", "Changes what you tell it to in Ask: hours, budget, reminders, calendar, clients and its own settings, with Undo", "Watches your balances, bills, subscriptions and dates", "Runs the rules you made, which can only alert you or write a brief"] },
  { title: "Asks first", items: ["Sending any email: you press Send, then have 10 seconds to undo", "Any change after reading an email, a file or the web in the same answer", "Deleting a file, and any part you switched to wait in Settings"] },
  { title: "Never does", items: ["Moves money, pays a bill or buys anything", "Cancels a subscription for you", "Deletes or labels your mail"] },
];

/** The permission tiers, in plain words. The rules live in code (`npm run safety`), not in the prompt. */
export function SafetyTiers() {
  return (
    <details className="more">
      <summary>What Opus can and can't do</summary>
      <div className="tiers">
        {TIERS.map((t) => <div key={t.title}><h3>{t.title}</h3><ul>{t.items.map((i) => <li key={i}>{i}</li>)}</ul></div>)}
      </div>
    </details>
  );
}
