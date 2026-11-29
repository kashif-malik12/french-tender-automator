# Guided tender response

Open a shortlisted tender, follow its original notice to the buyer’s portal, and download the full DCE. Open the tender workspace and choose **Analyse DCE** to upload the ZIP. The workspace preserves the extracted records and proposes requirements for human review.

1. Check extracted evidence against the official RC, CCTP and other contract documents. Record an eligibility decision and its reasons. Unknowns stay in REVIEW. A mandatory failure blocks approval.
2. Review the required documents, correct the checklist and link each mandatory deliverable to an official upload, company knowledge document, or reviewed generated draft. The official deadline is recorded separately. Confirm the checklist against the RC.
3. Generate technical and administrative drafts after approval. Edit all claims and commitments and approve the finished versions. Attach required official forms separately. The administrative note is a draft and carries no signature.
4. Enter estimated labour, overhead and other costs, then calculate the proposed offer for the target gross margin, excluding VAT. Approve it and enter amounts on the buyer’s required price schedule where applicable.
5. Validate the current response and download the ZIP. It contains the reviewed Word proposal, administrative note and linked response files. The internal calculator and submission receipt stay out of the package.
6. Open the official procurement portal and submit manually. Save the portal reference, time and receipt. Record the result in the workspace.

Automatic extraction can miss requirements. Record the official source and reconcile the list with the buyer’s latest documents before approving or exporting. Pricing and bid decisions always need human approval.

The database migration adds the JSONB column `tender_workspaces.response_workflow`. Rollback can restart the previous application images without undoing the additive column. Keep the column so decisions and receipts survive a rollback. Restore the database dump only in an isolated recovery database unless production recovery has been approved.
