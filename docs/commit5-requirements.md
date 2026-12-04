NEXT CRM UPDATE – APPROVAL, PIPELINE, AI, RATE MANAGEMENT & QUOTATION IMPROVEMENTS

Before implementing these changes, review the existing CRM functionality.

Important:

Do not recreate features that are already live and working.

Preserve existing workflows and database records.

Fix incorrect functionality rather than building duplicate modules.

Maintain existing user permissions and integrations.

Test all changes before considering them complete.

1. Quotation Approval – Check Existing Approval Logic

Currently, quotation confirmation approval seems to go to the Manager every time, without considering the approval cap.

Review the complete quotation approval workflow.

The approval conditions should be:

Margin below 5%: Manager approval required.

Quotation value above AED 100,000: Manager approval required.

If neither condition applies, quotation should proceed without unnecessary approval.

Manager approval should follow the existing approval hierarchy and should not be triggered for every quotation unnecessarily.

Check whether the current system is bypassing the approval cap or sending approval requests incorrectly.

Ensure that the approval conditions are applied consistently during initial quotation creation, revised quotations and customer negotiations.

2. Pipeline Names – Rename Existing Stages

Update the existing pipeline names as follows.

Existing Pipeline

New Pipeline Name

New Enquiries

New Enquiries

Waiting for Rates

Awaiting Agents Rates

Quotation to Make

Pending Quotation

Pending Approval

Manager Approval Pending

With the Customer

Awaiting Customer Approval

To Book

Yet to Book

Booking Pending

Pending Booking

Pre-Alert Pending

Awaiting Pre-Alert

Awaiting Handover

Pending Handover to Operations

Requirements:

Only rename the existing pipeline stages.

Do not create duplicate pipeline stages.

Preserve all existing enquiry records and their current pipeline positions.

Ensure all existing automation, notifications, filters, reports and dashboard counts continue working with the new names.

Check that the pipeline order remains unchanged.

3. Outlook – Open New Enquiry Directly Inside the Application

In the Outlook New Enquiry tab, AI reads the incoming enquiry email.

Currently, when I click See on Outlook, it opens the Outlook website in the browser.

I do not want this behaviour.

Requirements:

Open the selected email directly in the Outlook application or supported Outlook desktop/mail interface.

Use the appropriate Outlook deep link or supported integration.

Do not redirect the user to the Outlook website unnecessarily.

If Outlook desktop is unavailable, provide a suitable fallback.

Ensure the selected email opens correctly without losing the current CRM working context.

4. LCL Management – Restrict User Access

Currently, LCL Management is visible to all users.

This section should only be available to designated LCL team members.

Requirements:

Restrict the LCL Management menu and related pages to authorised LCL users.

Allow the administrator to assign users to the LCL team.

LCL Team Leader and Manager should have appropriate management permissions.

Other departments should not see or access the LCL Management section.

Apply access restrictions at the backend/API level as well, not just by hiding the menu.

Preserve existing LCL records and functionality.

5. Incoterm & Job Type – Correct AI Identification

There is still confusion in the AI Incoterm identification and Job Type selection.

Improve the logic to understand the actual service requirements.

Example: FOB shipment

If the customer requests an FOB shipment:

Incoterm: FOB.

Job Type: Port-to-Port.

Freight: Selected.

Clearance: Not selected by default.

Delivery: Not selected by default.

Other additional services: Not selected unless specifically requested.

If clearance, delivery or other services are required later, the user can manually select them.

Important AI logic:

Analyse the Incoterm and customer's actual requirements together.

Do not automatically select every available service.

Understand the responsibility under the selected Incoterm.

Suggest the appropriate Job Type.

If the customer requests additional services beyond the normal Incoterm scope, allow those services to be selected separately.

If information is unclear, ask for clarification rather than making assumptions.

Test FOB, EXW, FCA, CIF, CFR, DAP and DDP scenarios to ensure the logic is consistent.

6. HS Code – Search by Product Description

Improve the HS Code search functionality.

Currently, users should be able to search using both:

HS Code.

Product Description.

Requirements:

Allow users to enter a product description or commodity name.

AI should identify the closest matching HS Code suggestions.

Display multiple relevant matches where applicable.

Show the HS Code and corresponding product description.

Allow the user to select the appropriate match.

Display a confidence indicator or highlight when the match is uncertain.

Do not automatically confirm an HS Code when classification is ambiguous.

Allow manual HS Code entry as well.

The objective is to make HS Code identification faster and easier for the Operations and Documentation teams.

7. Button Animation – Improve Visual Feedback

Currently, button animation and interaction effects are very subtle.

Improve the visual feedback across the CRM.

Requirements:

Add more noticeable hover effects.

Improve click and pressed-state animations.

Add smooth transitions.

Show loading indicators when an action is being processed.

Provide clear success and error feedback after actions.

Make primary action buttons more distinguishable.

Maintain a professional design without excessive animations.

Apply consistently to important actions such as Save, Submit, Approve, Reject, Handover, AI Fill, Send Email and other frequently used buttons.

Do not compromise application performance or accessibility.

8. Vendor Rate History – AI-Based Rate Suggestions

Implement a vendor rate history and intelligent rate suggestion feature.

Example scenario:

We receive two or more enquiries for similar shipments with the same or comparable requirements.

When a new enquiry is created, AI should check whether we have previously received a rate for a similar shipment.

If a matching rate exists, display a suggestion:

Previous Vendor Rate Available

Vendor / Agent Name.

Previous quoted rate.

Currency.

POL and POD.

Shipment mode.

Container type, if applicable.

Cargo details.

Date the rate was received.

Rate validity date.

Related previous enquiry or quotation reference.

Example:

"We have previously received a rate from ABC Agent for a similar shipment. The quoted rate was USD 1,500, valid until 15 December 2026."

Requirements:

This suggestion should be available to every authorised user creating a similar enquiry.

Check the rate validity before suggesting it as an active rate.

Expired rates should be clearly identified and should not be presented as currently confirmed rates.

AI should compare shipment requirements, not just POL and POD.

Consider cargo type, volume, weight, container type, service scope and other relevant factors.

Allow the user to reuse a valid previous rate or request a fresh rate.

Provide a link to the previous enquiry and vendor quotation.

Maintain historical vendor rates for future reference.

Do not automatically use an old rate without user confirmation.

This check should be faster before user send to the agents for the quotation. 

The objective is to reduce repeated vendor enquiries and help us obtain quotations faster.

9. Quotation – Multi-Currency Local Charges & Improved Design

Improve the quotation currency calculation and customer-facing presentation.

Currency rules:

All local charges in the customer quotation should always be displayed in AED.

If the main freight is quoted in USD, the origin freight/vendor charges should remain in USD.

Other local charges should remain in AED.

Do not unnecessarily convert all charges into a single currency.

Example:

Description

Currency

Amount

Ocean Freight

USD

1,500.00

Origin Local Charges

AED

500.00

Destination Local Charges

AED

750.00

Documentation

AED

150.00

The final quotation should clearly display:

Total USD charges.

Total AED charges.

Final payable amounts.

Note should say VAT applicable

If a consolidated total is required, use a clearly identified exchange rate and show the converted total separately.

Customer-friendly quotation design:

The quotation should be simple, clean and easy for customers to understand.

Requirements:

Use clear sections for shipment details, freight charges, local charges and terms.

Make USD and AED totals visually distinct.

Avoid unnecessary technical information.

Use proper spacing, alignment and readable fonts.

Use subtle logistics-related doodles or clip-art illustrations, such as containers, ships, aircraft or trucks, where appropriate.

Keep the illustrations minimal and professional.

Maintain company branding and existing signature format.

Ensure the quotation is professional in PDF format and easy to read on mobile devices.

Do not make the quotation overly decorative or crowded. The pricing and shipment details must remain the main focus. 

10. Customer Negotiation – Send Only Selected Revised Quotation Options

We have already implemented customer negotiation and revised quotation options.

However, when a customer negotiates and we prepare a revised option, the system should not resend all the previous quotation options automatically.

Requirements:

Identify the existing quotation options and previously shared rates.

When the customer negotiates, allow the user to prepare and update only the relevant option.

When sending the revised quotation, send only the option that has been worked on.

Provide a selection option if the user wants to include other existing quotation options.

Allow the user to preview the selected options before sending.

Do not automatically include old, rejected or unchanged options.

Maintain the complete quotation history internally.

Clearly identify the latest revised option and its version.

Preserve the original quotation for reference.

Example:

We initially shared three options:

Option 1 – USD 1,500.

Option 2 – USD 1,700.

Option 3 – USD 1,900.

The customer negotiates Option 2.

We revise Option 2 to USD 1,600.

When sending the revised quotation, the default should be to send only Option 2 – USD 1,600.

If the user wants to include Options 1 and 3 again, they should be able to select them manually.

The objective is to avoid confusing customers by repeatedly sending all quotation options when only one option has been revised.

Final Testing Requirements

Before completing these updates:

Check the existing approval cap and identify why approvals are triggered unnecessarily.

Verify the pipeline renaming without affecting existing records.

Test Outlook email opening from the CRM.

Test LCL permissions using different user accounts.

Test Incoterm and Job Type selection with different shipment scenarios.

Test HS Code searches using product descriptions.

Verify button animations and loading feedback.

Test vendor rate suggestions using similar enquiries and expired rates.

Verify AED and USD calculations in quotation PDFs.

Test revised quotation sending with multiple options.

Final instruction: Do not rebuild existing features or change unrelated modules. Review the current implementation first, identify the exact issues and make only the necessary improvements. Ensure the entire CRM remains stable after the updates.