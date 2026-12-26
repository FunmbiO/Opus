# Invoices

Ask for one in your own words and the finished page appears under the answer.

| Say | What you get |
| --- | --- |
| "Invoice Dana for the retainer" | The deposit from Dana's contract |
| "Invoice Dana for the balance" | Everything on the contract, less the retainer |
| "Invoice Sam $400 for the car shoot, sam@example.com" | A new invoice for anyone, on the client list or not |
| "Add two extra hours at $60" / "Make it due on the 15th" | The same invoice, changed |
| "Show me Dana's invoice" | One you made before, with its download button |
| "Dana paid" / "Dana paid $200 of it" | Recorded, and the page says so |

If there is no price and no contract, Opus asks what to charge. It never makes up a price.

## Set once

Tell Ask, or use **Clients, Pricing & terms**:

- **How clients pay you**, for example "Clients pay me by e-transfer to pay@example.com". It is printed on every invoice.
- **Your tax number**, only if you charge tax. Tax is off until you set a rate.
- **Days to pay**, 14 unless you change it.

You can make and share an invoice before this is set. Sending from Opus waits for it, and says what is missing.

## Sending

**Download PDF** is right under the invoice in the chat. A computer saves the file; an iPhone opens its share sheet, where
you pick Save to Files, Messages or Mail.

Or let Opus email it: **Email it from Opus**, then **Send**. Opus never sends one by itself. It goes once, to the address on the screen. If the invoice changed after
you opened it, Opus refuses and shows you the new one. Changing one you already sent makes it "Not sent" again, so you can
send the new version. Recording a payment does not.

One past its due date shows on Today until it is paid. Opus does not contact the client about it.

## Good to know

- Numbers run in order for each year: JM-2026-001, JM-2026-002. Give your own ("number it JM-2026-045") and it carries on from there.
- A retainer counts on the balance invoice once it is recorded as paid. If it was never invoiced, the contract's figure is used.
- The page is drawn fresh each time, so a new phone number or payment address shows on every invoice you open, old ones included.
  The copy a client already has does not change.
- Deleting a client keeps their invoices.
- The JM mark is used only while the business is called Jaded Media. Any other name gets the same page without it.

Code: `agent/src/invoices.ts` (the record and the sums), `agent/src/invoicepdf.ts` (the page), `agent/src/send.ts` (the only
way one leaves). Fonts are Manrope and Yeseva One, both under the Open Font License, in `agent/assets/jaded/`.
