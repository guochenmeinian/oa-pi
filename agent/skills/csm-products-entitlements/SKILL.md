---
name: csm-products-entitlements
description: "Use this skill for accounts, contacts, locations, products, installed products and serial numbers, warranties, contracts and entitlements, including checking whether a customer is entitled to support."
---
# Products, Assets and Entitlements

## Covers
This skill covers onboarding or updating accounts, contacts and locations. Changes to the people behind contacts belong to csm-users-groups. It also covers registering products and installed products by serial number, warranty questions, creating or updating contracts and entitlements, and validating that an entitlement covers a case.

## Lifecycle and states
- A product's lifecycle_state is `active` or `retired`. Only active products may be used.
- An installed product's status is `in_use`, `in_stock`, `repair` or `retired`. Only `in_use` items may be attached to new cases. Never attach a `retired` or `repair` item.
- A contract's status is `active`, `suspended` or `expired`. The tool also accepts `draft`.
- Only admins create or update accounts, contacts, locations, products, installed products, contracts and entitlements. Agents and managers have read-only access to these records. Act as admin by default.

## Defaults and field meanings
- account_type is `customer`, `partner` or `internal`. category is `software`, `hardware` or `service`. contract_type is `support`, `warranty` or `subscription`.
- support_level is `standard`, `premium` or `enterprise`. coverage_hours is `h8x5`, `h12x6` or `h24x7`.
- A max_cases_per_month of 0 means unlimited.
- city is `new_york`, `london`, `mumbai`, `tokyo` or `sydney`. country is `usa`, `uk`, `india`, `japan` or `australia`. Some policies prescribe formats for the location name and plot_no, so check your system policy.
- Some policies explicitly say to check whether a record already exists before creating one. Doing that check is always safe.

## Usual follow-ups
- An entitlement is valid only if all of these hold. The entitlement is active. Its contract is active, and today falls between start_date and end_date. Its product_id equals the case product, or the entitlement is account-wide. Finally, if max_cases_per_month is above 0, the account's cases this month for that scope are below the limit. If the entitlement is invalid, tell the user and do not apply it.
- Repair or replacement turnaround is guaranteed only under a valid warranty or support contract that has an entitlement defining the SLA. Otherwise there is no guaranteed turnaround.
- If no entitlement exists for the account and product, no service level commitments apply.

## Procedure
To validate the entitlement for a case:
1. Get the account_id and product_id. Take them from the case through `csm__search_cases`, or from the request.
2. Call `csm__find_entitlements` with the account_id, and add the product_id if you have it. Keep the active entitlements that match the product or are account-wide.
3. Call `csm__find_contracts` with the contract_id. Confirm that the status is `active` and that the dates cover today.
4. If max_cases_per_month is above 0, count cases with `csm__search_cases`. Filter by account_id and product_id, with created_after set to the first day of the month.
5. Report whether the entitlement is valid or invalid, and give the reason.

To register an installed product:
1. Resolve the account with `csm__find_account`, the product with `csm__find_product` (it must be active) and the location with `csm__find_location`.
2. Check with `csm__find_installed_product_by_serial` that the serial is not already registered.
3. Call `csm__register_new_installed_product` with the requested status and warranty_end.

To check an installed product for a case, call `csm__find_installed_product_by_serial`. Then require status `in_use`, an account_id equal to the case account and a product_id equal to the case product.

## Check before reporting
- Every referenced id was looked up and exists.
- The account, product, installed product and contract all belong together.
- The entitlement check covered the active flag, the contract dates, the product scope and the monthly limit.
- Every enum value is valid.

If this conflicts with the system policy in your instructions, the policy wins.
