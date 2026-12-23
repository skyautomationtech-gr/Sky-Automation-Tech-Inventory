# Reset Business Data — Final Scope & Step-by-Step Guide

> **Permanent `/firestore.rules` has NOT been modified.**  
> For Part B execution, use the temporary rules file **`docs/firestore.rules.reset-window.txt`**, and restore normal `firestore.rules` immediately after the reset finishes.

- **Firebase Project:** `sky-automation-tech-inventory`
- **Database ID:** `ai-studio-6630a5d3-18da-424e-ba5b-db65e1dcfa41`
- **Verified Owner Account:** `skyautomationtech@gmail.com` (`email_verified == true`)
- **Daily Safety Cap (Spark Plan):** `18,000` deletes per day (auto-stops cleanly with resume state saved in browser)

---

## 1. Final Confirmed Scope

### KEEP (Untouched)
- `products` where `status == 'pending_review'` (Inventory > Pending Approvals) **with all images and fields**
- `users` (including pending sign-up requests, plus `loginHistory` & `private` subcollections)
- `settings/company`
- `settings/rolePermissions`
- `settings/preOrderSettings`
- `subBrands`
- `categories`, `brands`, `productColors`, `productModels`
- `fin_couriers`, `fin_categories` *(documents kept)*

### RESET (Documents Kept, Fields Reset)
- `settings/invoiceCounters` → reset counters to `0`
- `settings/customerCounter` → reset counter to `0`
- `settings/preOrderCounter` → reset counter to `0`
- `settings/supplierCounter` → reset counter to `0`
- `hr_counters/main` → `nextNumber = 1`
- `fin_accounts/*` → `currentBalance = 0` and `openingBalance = 0` *(account docs kept)*
- `fin_settings/config` → `openingConfirmed = false`

### DELETE (Everything Else)
- `products` where `status != 'pending_review'` (approved, out of stock, archived, deletion-request)
- `stockLogs`
- `orders`, `invoices`
- `preOrders` **and ALL 7 subcollections** (deleted children-first): `payments`, `statusHistory`, `private`, `receipts`, `shipment`, `shipmentDocs`, `shipmentEvents`
- `preOrderAudit`, `preOrderNotifications`, `preOrderSupplierPayments`, `accountingPostings`, `payments_txn_locks`, `publicTracking`
- `customers`, `customerPhones`
- `suppliers`, `supplierPayments`
- `hr_staff` **and** `hr_staff/{hrId}/reviews` (reviews deleted first)
- `fin_ledger`, `fin_audit`, `fin_summary`, `fin_receivables`, `fin_receipts`
- `dashboard_summary`, `preOrderStats` *(recomputed immediately after deletion)*
- Legacy/formerly unclassified collections: `presence`, `attendance`, `auditLogs`, `liveLoginCodes`, `preOrderConversions`, `stockPurchases`, `expenses`, `incomes`, `notifications`, `branches`, `investments`, `companyPurchases`, `companyLosses`, `cashReconciliations`, `otherReceivables`, `paymentPlatformLedger`, `importShippingCosts`, `chartOfAccounts`, `accountingVouchers`, `cashTransactions`, `financeDaily`, `financeSnapshots`, `monthlyClosings` (+ `versions` subcollection), `monthlyClosingLocks`, `settings/accountingBaseline`, `settings/accountingAllocation`, `settings/cashBalance`

---

## 2. Plain Step-by-Step Instructions (Non-Developer Friendly)

Follow these steps **in exact order**:

1. **Open Firebase Rules Editor**
   - Go to **Firebase Console** → select project **`sky-automation-tech-inventory`**
   - Open **Firestore Database** → click the **Rules** tab.

2. **Publish the Temporary Reset Rules**
   - Open **`docs/firestore.rules.reset-window.txt`** in this project and select **all** text (`Ctrl+A` / `Cmd+A`), then copy it.
   - Replace everything in the Firebase Console Rules editor with that text.
   - Click **Publish**.  
   *(Only `skyautomationtech@gmail.com` with verified email gets temporary delete/reset access. No other user is affected. This adds 0 extra rule reads.)*

3. **Run the Preview & Unlock the 4 Gates**
   - Log into the app as **`skyautomationtech@gmail.com`**.
   - Go to **Company Settings** → **08. Danger Zone**.
   - Click **Preview what will be deleted** (Gate 1). Check the `pending_review` products listed as KEPT.
   - Either complete **Step 2: Download full backup** (valid 24h) **OR** tick `"I do not need a backup, all this data may be lost forever"` (Gate 2).
   - Type the exact phrase: **`DELETE EVERYTHING EXCEPT PENDING APPROVAL PRODUCTS`** (Gate 3).
   - Click **Run reset**, wait for the **5-second countdown** in the final dialog, and click **Confirm & Start Reset** (Gate 4).

4. **Monitor Progress (and Resume Next Day if Needed)**
   - The engine deletes children before parents in batches of up to 400.
   - You can click **Pause**, **Resume**, or **Cancel** anytime — progress is saved in your browser.
   - If you have more than **18,000** documents to delete, it stops automatically and shows:
     > `"Daily limit reached, resume after 14:00 Asia/Dhaka (quota reset)"`
   - Wait until after **14:00 Asia/Dhaka**, open Danger Zone again in the **same browser**, and click **Resume Reset**.

5. **IMMEDIATELY Restore Normal Security Rules**
   - As soon as the reset report shows **Completed**:
   - Open your normal permanent **`firestore.rules`** file in this project, select all text, and copy it.
   - Go back to **Firebase Console → Firestore Database → Rules**, paste the normal rules, and click **Publish**.
   - **Do not leave the temporary reset rules published.**

6. **Post-Reset Checklist**
   - Copy/save the final report using **Copy report**.
   - Open **Finance** and re-enter your real **Opening Balances**.
   - Confirm **City Bank** and every **wallet/cash account** starts at **0** before entering opening balances.
   - Go to **Company Settings → Integrations → Data Health Check (Section 5E)** and run a quick check to confirm everything looks healthy.
   - Hard-refresh the app (`Ctrl+Shift+R` / `Cmd+Shift+R`) on all staff devices.

---

## 3. Safety & Protection Details

- **Hard-coded KEEP protection**: `assertDeletePlanSafe()` throws immediately if any KEEP or RESET collection/doc ever enters the delete plan.
- **Live `pending_review` re-check**: Every product document's `status` is re-read right before its delete batch. If someone moved it to `pending_review` during the run, it is skipped and listed in the final report.
- **Temporary rules scope**: Only `request.auth.token.email_verified == true && request.auth.token.email.lower() == 'skyautomationtech@gmail.com'` is granted temporary override via `isVerifiedOwnerReset()`. Permanent `firestore.rules` stays untouched.
- **Circuit breaker exemption**: `runWithMaintenanceExemption()` bypasses client meter caps **only** inside the Part B reset execution block and always resets back to `false` in `finally`.
- **Automatic summary rebuild**: After deletion completes, `dashboard_summary/inventory` is recomputed from kept `pending_review` products, empty `preOrderStats/summary` & `fin_summary/global` documents are created with zeros, and local/memory caches are cleared.
