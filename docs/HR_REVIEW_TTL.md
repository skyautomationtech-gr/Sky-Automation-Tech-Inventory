# Automatic 40-Day Deletion Setup for HR Reviews (Firestore TTL)

HR reviews automatically expire **40 days** after they are submitted.

- **In the app (instant)**: As soon as a review passes 40 days (`expiresAt`), the app hides it immediately on the HR dashboard, cards, and Reviews timeline.
- **In Firebase (permanent automatic cleanup)**: You turn on a **one-time Firestore TTL policy** so Google Cloud deletes expired review documents automatically in the background with **zero app timers** and **zero read cost** inside your app.

---

## One-Time Setup Steps in Firebase Console (No Coding Required)

1. Open the **[Firebase Console](https://console.firebase.google.com/)** and select your project.
2. In the left menu, click **Build** -> **Firestore Database**.
3. Look at the top tabs inside Firestore Database (**Data**, **Rules**, **Indexes**, **Usage**, **TTL**) and click **TTL**.
4. Click **Create policy**.
5. Fill in the two fields exactly as shown below:
   - **Collection group**: `reviews`
   - **Timestamp field**: `expiresAt`
6. Leave everything else at its default setting and click **Create**.

After a few minutes, the policy status will change to **Active / Serving**.

---

## Important Note About Timing (~24-Hour Lag)

- Firestore TTL deletion runs as a background cleanup job and is **not instant** — it typically permanently deletes an expired document **within ~24 hours** after its `expiresAt` timestamp passes.
- Because the app already filters out every review where `expiresAt <= now` in the browser, **expired reviews disappear from all screens right at the 40-day mark** even while waiting for Firestore's background TTL cleanup to finish.
- Notice that `hr_staff.reviewIndex` entries also carry `expiresAtMs` and are filtered immediately in the browser and pruned automatically whenever a new review is submitted.

---

## What Permissions & Security Rules Enforce

- Reviews are **append-only**: nobody (neither Admin nor Super Admin) can edit or manually delete submitted reviews.
- An HR staff member whose user account is linked to an HR profile (`linkedUserUid`) **cannot view or submit reviews for themselves**.
- Every new review enforces `expiresAt` = `createdAt + 40 days` in `firestore.rules`.
