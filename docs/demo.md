# Presenting Ridian

This takes about five minutes. Run the analyses before you start, because the AI review can take a few minutes.

**The point to make:** Ridian does not just review financial code. It shows how a change could expose
people to real abuse, before it is deployed.

## 1. The problem (30 seconds)

Open pull request 1 in `upi-payment-demo`, "Finish payments with one tap". It is short, tidy and its tests
pass. Ask the audience if they would approve it.

## 2. What Ridian finds (2 minutes)

1. Under **Pull requests**, open the pull request and choose **Analyse**. Point out the
   linked issue: every payment must show and validate the recipient, then ask for confirmation.
2. The report opens by itself. The score is 60, high risk.
3. Go to **Financial threats**. The change removed recipient validation, explicit confirmation and
   the step that shows the recipient and amount.
4. Show **Security controls** on the same tab. Duplicate prevention, amount checks and limits are still there, and Ridian says so.
5. Go to **Findings**. The first one shows the removed line, how it could be abused and the fix.
6. Go to **Security tests** and copy a skeleton.

## 3. It is not a fixed answer (1 minute)

| Pull request | Result | Why |
|---|---|---|
| Pay requests from saved contacts automatically | 80, critical | The code approves the payment for the user |
| Count pending payments towards the daily limit | 43, medium | A good fix. Every control is in place, and its test is recognised |
| Show the currency on receipts | 6, low | Not a financial operation, so the threat check adds nothing |

These scores come from the fixed rules alone. With the AI review on, they can change.

## 4. What else could break (1 minute)

In `banking-api-demo`, open "Rename get_user to find_user". One caller was missed, so the payment service would crash.
Open the **Dependencies** tab to see who depends on it. Then show "Let customers reset a forgotten
password", where the change drops the identity check that BANK-101 asks for.

## 5. Close (30 seconds)

- The score follows fixed rules, and every point has a reason.
- Findings show their evidence, and say whether they are confirmed or need checking.
- Ridian advises. People decide.

## Questions you may get

**Does the AI set the score?** No. It can raise findings with a quote from the code, and fixed rules do the scoring.

**What if the AI is wrong or unavailable?** Findings without a real quote are dropped. If the AI is down, the
other checks still run and the report says so.

**Can a comment in the code trick it?** Comments are never counted as a check, and text aimed at an AI
reviewer is reported.

**Which languages work?** The full analysis is for Python.

**Who is it for?** Teams that ship payment or banking software, and the product owners who wrote the requirement.
To show value in your own team, compare the weaknesses found before merging with those found later.
