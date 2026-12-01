CRM Updates – Quotation, Booking, AI Logic & Vendor Coordination
Before making any changes, review the entire existing CRM workflow and identify which of the below features are already implemented and working.
Important instructions:
•	If any feature is already live and working correctly, KEEP IT AS IT IS.
•	Do not duplicate, recreate, or overwrite existing functionality.
•	Do not disturb any existing workflows, data, templates, permissions, or integrations.
•	Only update missing features or fix existing features that are not working as expected.
•	Maintain the current CRM structure and follow the existing coding patterns.
•	Test the complete workflow after implementation to ensure there are no conflicts.
1. Quotation Approval – Set Approval Criteria
Not every quotation needs approval from the Salesman.
Implement the following approval conditions:
•	Margin below 5%: Requires Salesman approval.
•	Quotation value above AED 100,000: Requires Salesman approval.
•	Quotations that do not meet either of these conditions should proceed without Salesman approval.
The approval logic should work based on these conditions without unnecessarily blocking normal quotations.
2. Booking Confirmation – Operational Workflow
Once the customer confirms the quotation and the booking is placed and confirmed, the next workflow should be:
1.	Booking confirmation.
2.	Container loading follow-up.
3.	Shipping Line / Agent follow-up for loading status.
4.	BL (Bill of Lading) follow-up.
5.	Confirm the vessel sailing and verify all relevant shipment details.
6.	Only after sailing is confirmed and all details are verified should the Pre-Alert follow-up process begin.
Important: Do not trigger the Pre-Alert follow-up immediately after booking confirmation. It should only start once the sailing is confirmed.
3. Customer Shipper Details & Agent Coordination
Once the customer confirms the quotation/rate, the CRM should request the shipper details required for shipment coordination.
•	The customer should provide the shipper details after rate confirmation.
•	If the customer does not provide the required information, AI should identify the missing details and automatically request them from the customer.
•	AI should understand the information already provided and must not repeatedly ask for details that are already available.
•	Once the shipper details are received and verified, they should be included when placing the booking with the agent/vendor.
•	Simultaneously, the agent/vendor details should also be shared with the customer for coordination.
Maintain separate customer and vendor communication workflows, ensuring both parties receive the relevant information at the appropriate stage.
4. Email Templates – Remove Duplicate Thank You Card
Review all existing email templates.
•	Remove the separate Thank You card currently appearing below the email templates.
•	We are already using the signature card, so the additional Thank You card is unnecessary.
•	Instead, display only "Thanks and Regards" immediately above the existing signature card.
Apply this consistently across all relevant email templates without disturbing the existing signature formatting.
5. AI Suggestion Page – Auto Scroll
Currently, when I select an AI suggestion using the AI Fill option, the system should automatically navigate to the corresponding field or section.
Implement automatic scrolling:
•	When the user clicks AI Fill, automatically scroll to the relevant section.
•	Highlight or focus the corresponding field so the user can easily identify where the information has been populated.
•	Ensure this works across all relevant sections of the enquiry and quotation forms.
•	Do not scroll to the top of the page unnecessarily.
6. Smarter AI Incoterm Identification – Ex-Work
Improve AI's ability to identify the correct Incoterm based on the customer's actual requirements.
For example:
•	When the customer provides both a pickup/collection address and a delivery address, AI should identify this as a potential EXW (Ex Works) / door-to-door shipment requirement.
•	AI should analyse the complete shipment requirements instead of simply identifying individual addresses.
•	Consider the collection responsibility, origin clearance, export handling, freight, destination clearance and final delivery requirements before determining the correct Incoterm.
•	If the Incoterm is unclear or there is insufficient information, AI must ask the customer for clarification and reconfirm before finalising it.
Important: Do not automatically assign EXW just because two addresses are provided. Analyse the customer's actual responsibility and service requirements before selecting the Incoterm.
7. AI Port Suggestions – POL & POD
When the customer provides only a collection address and delivery address:
•	AI should identify the nearest suitable origin port (POL) based on the collection address.
•	AI should identify the nearest suitable destination port (POD) based on the delivery address.
•	Suggest the ports automatically instead of leaving POL and POD blank.
•	Allow the user to review and modify the suggested ports before proceeding.
•	Consider the actual available shipping ports and geographical suitability.
Important: Never populate POL directly with the collection address or POD directly with the delivery address. POL and POD must be actual suitable port locations.
8. Customer Attachments – Share Documents with Vendor
When the customer attaches documents such as:
•	DG Declaration
•	Packing List
•	Commercial Invoice
•	MSDS
•	Other shipment-related documents
These documents should automatically be included as attachments when sending the rate enquiry to the agent/vendor.
However:
•	Display the available attachments to the user before sending the vendor email.
•	Allow the user to untick any document that is not required for the rate enquiry.
•	Only the selected documents should be attached to the vendor email.
•	Preserve the original customer attachments in the CRM.
•	Do not send documents that have been excluded by the user.
9. Vendor Email – Shorten Cargo Description
Improve the cargo description formatting in vendor emails.
•	If the cargo description is too long, AI should generate a shorter, clear and relevant description.
•	Retain all important technical details required by the agent to quote correctly.
•	Avoid unnecessary sentences, repeated information and lengthy explanations.
•	Do not remove important cargo details such as commodity, packaging, dimensions, weight, quantity or DG information.
The objective is to make vendor emails professional, concise and easy to understand.
10. Vendor Rate Entry – Multiple Currencies & Line Items
Currently, the following message appears during vendor rate entry:
"The lines are in more than one currency only the total is saved - add the lines on the request if needed."
This needs to be corrected.
Even when the vendor provides multiple rate components, the CRM must capture and calculate them correctly.
Requirements:
•	Allow multiple rate line items.
•	Capture each charge separately with its corresponding amount and currency.
•	Support AED and USD, others if applicable. 
•	Calculate the total correctly when all line items are in the same currency.
•	If the vendor provides multiple charges in different currencies, do not simply discard the individual line items or save only the total.
•	Preserve the original currency and amount of every charge.
•	Where a consolidated total is required, use a defined exchange rate and display the converted amount clearly.
•	The user should be able to review and edit the individual charges before confirming the vendor rate.
•	Ensure the final vendor quotation and customer quotation reflect the correct amounts and currencies.
Important: Do not silently add AED and USD amounts together without currency conversion. Preserve the original rate breakdown and make the consolidated currency and exchange rate transparent.
11. Customer Rate Negotiation – AI Analysis & Vendor Negotiation
When the customer sends a negotiation or requests a revised rate, AI should read and understand the customer's message and identify the target rate.
When the user selects "Ask the Agent for This Rate", the system must follow the correct rate reference.
Requirements:
•	The rate requested from the vendor must be based on our existing vendor-quoted rate, not directly on the customer's target price.
•	The customer's target price may include our selling margin and other charges. Therefore, AI must not blindly pass the customer's target price to the vendor.
•	AI should analyse the existing vendor rate, our selling rate, margin and customer's target price.
•	Calculate how much reduction is required from the vendor to help us match the customer's target price.
•	Identify which vendor charges could potentially be negotiated or reduced.
•	If the target rate can be negotiated with another vendor, a suggestion is also required. 
•	Suggest a reasonable negotiation amount to the agent.
•	Show the expected revised cost and resulting margin if the vendor agrees.
The objective is to negotiate intelligently with the vendor while protecting our business margin.
12. Match Customer Target Rate – Margin Adjustment
If we can manage the customer's target rate without further vendor negotiation, provide an option to match the customer's target rate by adjusting our selling margin.
Requirements:
•	Show the existing selling rate, vendor cost, current margin and customer's target rate.
•	Calculate the revised margin automatically.
•	Allow the authorised user to adjust the margin and match the customer's target rate.
•	Clearly show the resulting profit or loss before confirmation.
•	If the revised rate results in a negative margin or an approval condition is triggered, follow the existing quotation approval rules.
•	Once confirmed, update the quotation with the revised selling rate.
This should be a separate option from vendor negotiation.
13. Quotation Value – Automatic Round Off
Implement automatic quotation value rounding.
•	Round off the final quotation value to a suitable close-up amount.
•	Apply the rounding adjustment to the final quotation total.
•	Do not display a separate rounding adjustment or rounding line in the customer-facing quotation.
•	Ensure the displayed final quotation amount is the rounded amount.
•	Maintain the actual calculated amount and rounding difference internally for accounting and audit purposes.
•	Ensure VAT calculations and the final payable amount remain accurate and compliant.
14. AI Suggestion Page – Improve Layout & Temporary Close
The current AI Suggestion page is congested and takes up unnecessary working space.
Improve the layout:
•	Organise suggestions properly by relevant sections.
•	Remove unnecessary information and repeated suggestions.
•	Make the page cleaner, more compact and user-friendly.
•	Ensure suggestions are easy to read and select.
•	Avoid blocking the main working area.
Temporary Close Functionality:
•	Provide a close button so users can temporarily hide the AI Suggestion panel.
•	Closing the panel should not permanently dismiss or delete the suggestions.
•	If the user navigates to another page and returns, the suggestions should still be available.
•	Suggestions should only disappear when they are completed, dismissed through an appropriate action, or no longer relevant.
•	Do not permanently remove suggestions simply because the user closes the panel.
15. BL Confirmation – Confirm BL Release Method
Once the customer confirms the BL details, the system should ask the customer to confirm the preferred BL release method.
Provide the following options:
1.	Original Bill of Lading.
2.	Telex Release.
3.	Sea Waybill.
4.	Any other available BL release option, where applicable.
Requirements:
•	The selected method must be recorded against the shipment.
•	Share the confirmed BL release instruction with the agent/vendor.
•	Keep the BL release method visible in the shipment records.
•	If the customer has not confirmed the method, keep it pending and follow up.
•	Do not assume the release method without customer confirmation.
16. Shipment Changes – AI Email Monitoring & Notifications
AI should continuously monitor relevant shipment-related email communications from agents, shipping lines, customers and other parties.
Identify changes relating to:
•	Container loading schedules.
•	Vessel details and vessel changes.
•	ETD and ETA changes.
•	Transshipment details.
•	Shipping line changes.
•	Port changes.
•	Loading delays.
•	BL amendments.
•	Any other shipment-related operational changes.
Requirements:
•	AI should read incoming emails and identify whether they contain new information or changes to previously confirmed details.
•	Compare the new information against the existing shipment records.
•	Highlight the changes clearly in the CRM.
•	Notify the responsible operation coordinator.
•	If the change affects the customer, prepare a notification to the customer with the reason for the change.
•	Allow the user to review and send the customer notification.
•	Maintain a history of changes, including the previous value, revised value, date and source email.
Do not send unnecessary notifications for routine emails that do not contain actual changes.
17. Pre-Alert – Document Verification & Cost Comparison
Pre-Alert means the vendor shares the shipment documents after the vessel has sailed.
The expected documents include:
•	Master Bill of Lading (MBL).
•	House Bill of Lading (HBL), where applicable.
•	Vendor freight invoice.
•	Other relevant supporting shipment documents.
AI should automatically read, verify and compare these documents against the existing booking, confirmed quotation and vendor rate.
Document verification:
•	Compare the MBL and HBL details against the previously confirmed shipment information.
•	Check shipper, consignee, notify party, container number, seal number, cargo description, packages, weight, volume, ports, vessel and sailing details.
•	Identify any missing or inconsistent information.
•	Highlight all mismatches for the operation team to review.
Vendor invoice verification:
Compare the vendor's final invoice against the previously agreed vendor rate.
Example:
•	Previously agreed vendor cost: USD 10,000.
•	Vendor's final invoice: USD 10,500.
•	Difference: USD 500.
AI should immediately highlight the additional USD 500 and identify the difference.
Also check:
•	Additional charges not included in the original quotation.
•	Changes in agreed freight rates.
•	Incorrect currency.
•	Duplicate charges.
•	Unexpected local charges.
•	Any other cost differences.
Show the agreed amount, actual invoiced amount and difference separately.
Important:
•	Do not automatically approve additional charges.
•	Highlight discrepancies and send them for user review.
•	Allow the user to accept, reject or query the additional charges.
•	Maintain the original agreed rate for audit and comparison.
18. Document Management – Automatic Saving & Duplicate Prevention
Improve the document management section so that shipment-related documents are automatically saved.
Customer documents:
When the customer sends documents such as:
•	Commercial Invoice.
•	Packing List.
•	DG Declaration.
•	MSDS.
•	Other supporting documents.
AI should identify the document type and automatically save it in the appropriate shipment record.
Vendor documents:
When the vendor sends:
•	MBL.
•	HBL.
•	Vendor Invoice.
•	Arrival Notice.
•	Other supporting documents.
The system should identify and save them under the correct shipment.
Requirements:
•	Automatically identify document types.
•	Link documents to the correct enquiry, booking or operation.
•	Maintain separate customer and vendor document records where required.
•	Avoid saving duplicate documents.
•	If the same document is received again, identify whether it is an exact duplicate or a revised version.
•	Do not overwrite an older document when a revised version is received.
•	Maintain document version history where applicable.
•	Allow users to view, download and manage saved documents.
Ensure no important document is missed or incorrectly linked to another shipment.
19. Operations Department – Automatic Division Allocation
Once the Pre-Alert documents are received, verified and the shipment is ready for operational handover, the operation has the following team; these have handled by different teams. This should be prebuilt. For each operation, each division has the team leader and manager; they can create the user underthem.
•	Sea Import.
•	Sea Export.
•	Air Import.
•	Air Export.
•	Land Import.
•	Land Export.
•	Other applicable operational divisions.
Automatic allocation:
•	Based on the shipment mode and direction, automatically identify the correct division.
•	When the user presses the Handover button, the shipment should automatically move to the appropriate operational team.
•	Assign the shipment to the relevant team and display it in their work queue.
•	Maintain the existing shipment reference and all related documents.
•	Notify the assigned team about the new handover.
The user should not need to manually select the department every time if the shipment information already identifies the correct division.
20. Documentation Department – Division & Workflow
After the Operations team coordinates with the shipping line/agent and obtains the Delivery Order (DO), the shipment should be handed over to the Documentation department for customs clearance and related documentation activities.
Create the following divisions under Documentation:
1.	Import Handler.
2.	Export Handler.
3.	Land Handler.
4.	PRO.
Workflow:
1.	Operations team coordinates with the shipping line/agent.
2.	DO is obtained where applicable.
3.	Operations team hands over the shipment to the appropriate Documentation division.
4.	Documentation team handles customs clearance, declarations, permits and other required formalities.
5.	Once clearance is completed, Documentation team updates the status and uploads the relevant documents.
6.	Documentation team hands the shipment back to the Operations team.
7.	Operations team continues with the delivery or next operational activity.
Requirements:
•	Automatically identify the correct documentation division based on the shipment type and requirements.
•	Provide clear Handover and Return to Operations actions.
•	Maintain the complete handover history.
•	Notify the respective teams when a shipment is assigned or returned.
•	Do not allow a shipment to be marked as cleared without the required clearance confirmation and supporting documents.
21. Transportation Department – Delivery Coordination
The Operations team/coordinator should manage delivery requirements whenever transportation is required.
Once delivery is required:
•	The Operations team should coordinate with the transporter.
•	Provide a dedicated handover option to the Transportation department.
•	Send the relevant delivery information to the Transportation team.
•	Include collection address, delivery address, cargo details, vehicle requirements, delivery date/time, contact details and other necessary instructions.
Transportation rate communication:
•	The transporter email must include the agreed transportation cost.
•	This rate must be taken from the cost side of the original quotation, not the customer selling price.
•	Do not expose our customer selling rate or margin to the transporter.
•	Allow the Transportation team to coordinate and confirm the delivery using the existing delivery movement workflow.
Keep the existing transportation movement process intact and integrate the new departmental handover into it rather than creating a duplicate delivery workflow.
22. Final Cost Sheet – Additional Charges & Cost Control
All agreed vendor and transportation costs should be available from the original quotation/booking.
The customer quotation is already prepared on an ALL-IN basis, and our terms and conditions clearly mention that any additional charges outside the agreed scope will be chargeable.
Therefore, all additional operational expenses must be properly captured.
Requirements:
•	The original agreed vendor cost must remain unchanged in the system.
•	Any additional charges raised by the Operations team must be recorded.
•	Any additional charges raised by the Documentation team must be recorded.
•	Any additional transportation charges must be recorded.
•	Capture the charge description, amount, currency, responsible department, reason and supporting documents.
•	Clearly distinguish between original agreed costs and additional costs.
•	Ensure additional charges are not silently added to the original quotation.
•	Generate a consolidated Final Cost Sheet showing all original and additional costs.
Final Cost Sheet should include:
1.	Original vendor/agreed freight costs.
2.	Origin local charges.
3.	Destination local charges.
4.	Documentation and clearance expenses.
5.	Transportation costs.
6.	Additional operational charges.
7.	Additional transportation charges.
8.	Other approved expenses.
9.	Total actual cost.
10.	Original quoted selling amount.
11.	Final gross profit and margin.
Additional charge control:
•	If an additional charge is incurred, the responsible team must provide a reason.
•	Supporting documents or vendor confirmation should be attached wherever applicable.
•	The Operations/Accounts team should be able to review and approve the additional costs.
•	Maintain a clear audit trail of who added, modified and approved each charge.
•	If an additional charge is recoverable from the customer, flag it for customer approval and additional billing.
•	Do not automatically assume that every extra operational expense is chargeable to the customer.
Important: The system must preserve the original ALL-IN agreed cost and separately identify any additional expenses. This is essential for accurate shipment profitability and cost control.

 

preserving the existing CRM and database structure wherever possible. Especially ensure that original agreed costs, additional costs and customer-billable charges are three separately identifiable figures. This will prevent confusion when calculating the actual shipment profit.

23. Accounts Department – Consolidated Cost & Selling Sheet Handover
Once the Operations team completes the shipment activities and all relevant costs are updated, the complete shipment cost sheet must be submitted to the Accounts department for review and further processing.
The Accounts team should receive one consolidated cost and selling sheet containing all expenses, agreed rates, additional charges and the original customer selling price.
A. Cost Breakdown
Clearly separate and display all costs based on their respective sources:
1.	Agent / Vendor Costs
o	Original agreed freight rate.
o	Origin and destination charges.
o	Additional vendor charges, if any.
o	Final vendor invoice amount.
2.	Other Party Costs
o	Shipping line charges.
o	Customs-related expenses.
o	Documentation charges.
o	Other third-party service charges.
o	Any additional expenses incurred.
3.	Operations Team Costs
o	Additional operational expenses.
o	Clearance-related expenses.
o	Other charges incurred by the Operations team.
4.	Transportation Costs
o	Original agreed transportation rate.
o	Additional transportation charges.
o	Other delivery-related expenses.
B. Customer Selling Breakdown
The system must also display the selling price based on the original quotation shared and confirmed by the customer.
Include:
•	Original quoted selling amount.
•	Confirmed revised selling amount, if negotiation was accepted.
•	Additional charges approved by the customer, if any.
•	Final customer billing amount.
•	Applicable VAT.
Do not overwrite the original quotation value. Maintain the original and revised selling amounts separately for reference.
C. Consolidated Final Cost & Profitability
Generate one complete consolidated sheet showing:
Description	Amount
Agent / Vendor Cost	Actual amount
Other Party Costs	Actual amount
Operations Costs	Actual amount
Transportation Costs	Actual amount
Additional Approved Expenses	Actual amount
Total Actual Cost	Calculated total
Original Customer Selling Price	Quoted amount
Revised / Approved Additional Selling	If applicable
Final Selling Amount	Calculated total
Gross Profit	Final Selling - Total Actual Cost
Gross Profit Margin	Calculated percentage
All amounts must be calculated using the correct currency and approved exchange rates. Do not combine different currencies without conversion.
D. Accounts Handover & Verification
•	Provide a dedicated Submit to Accounts button once the required operational cost details are completed.
•	Before submission, validate that all available vendor invoices, supporting documents and additional expense details are attached.
•	Accounts should receive the complete consolidated cost and selling sheet, not individual unconnected cost entries.
•	Allow Accounts to review each cost component and supporting document.
•	Highlight any missing invoices, unapproved additional charges or discrepancies.
•	Accounts should be able to approve, reject or return the cost sheet to the relevant department for clarification.
•	Once approved, lock the submitted version against unauthorised changes. Any subsequent amendments should follow an authorised revision process.
•	Maintain a complete audit trail of submissions, approvals and revisions.
Important: The final objective is to give the Accounts team a complete picture of how much we agreed to pay each agent/vendor and other service providers, how much the Operations and Transportation teams incurred, how much we quoted and agreed to collect from the customer, and what the actual shipment profit is.
The entire process should be consolidated into one accurate, transparent and easy-to-understand shipment cost and selling sheet.

