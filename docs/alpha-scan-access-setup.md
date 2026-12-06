# Alpha Strategy scan access setup

This feature adds server-verified scan credits and Telegram membership checks to the Strategy page.

## Access rules

- New Learn With Alpha accounts receive 50 starter tokens.
- Each manual click on **Start Analyzing** (including a coin's **Analyze** action) consumes 10 tokens.
- Automatic 5-minute refreshes started by an authorized manual scan do not consume extra tokens.
- A linked Telegram account that is currently a member of **Alpha Premium Signals** gets unlimited scans.
- Membership is checked through Telegram's Bot API. A Telegram username typed by a user is never accepted as proof.

## Before enabling

1. The scan-access migrations `20261206134913_alpha_scan_access.sql` and `20261206134928_lock_down_alpha_scan_credit_trigger.sql` are already applied to the connected production Supabase project. Apply both files in order only when setting up a separate fresh Supabase project.
2. Confirm the Vercel **Production** environment has these server-side variables: `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SECRET_KEY`, `BOT_TOKEN`, and `PRIVATE_CHANNEL_ID`. The current project configuration has the sensitive Telegram/service-role variables scoped to Production only; if you want to test a Preview deployment, add the same variables to the Preview environment too. Do not expose `SUPABASE_SECRET_KEY` or `BOT_TOKEN` to browser code.
3. In Telegram, open **@BotFather**, use `/setdomain`, select **@LearnWithAlphaStrategyBot**, and set the domain to `learn-with-alpha.vercel.app`. This is required for Telegram Login Widget authentication.
4. Add **@LearnWithAlphaStrategyBot** to **Alpha Premium Signals** as an administrator. The endpoint checks the bot's admin status and each linked user's current membership.
5. Deploy the feature branch only after the migration and BotFather domain setup are complete. The API route does not change the existing Telegram webhook.

## Verification checklist

- Create a new account and confirm its balance is 50.
- Click Start Analyzing once; the balance should become 40.
- Click Analyze on a coin row; it should also consume 10.
- Join Alpha Premium Signals, sign in, and link the Telegram account using the widget; the UI should show **UNLIMITED SCANS**.
- Remove the linked Telegram account from the group; refresh access and verify unlimited status is revoked.
- Confirm a user with fewer than 10 tokens cannot start a manual scan.

## Enforcement boundary

The credit deduction and membership decision are server-side and atomic. The current market scan calculations still execute in the browser, so this protects the normal website controls but is not a tamper-proof paywall against a technically advanced user who manually invokes client-side code. Strict anti-bypass enforcement would require moving scan execution to a server-side worker/API before relying on tokens as a hard access boundary.
