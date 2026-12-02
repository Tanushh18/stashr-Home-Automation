# Tasks CRM to Stashr: MongoDB Atlas merge

Stashr now has the same model names and MongoDB collection names as the Tasks app.

| Mongoose model | MongoDB collection |
|---|---|
| Lead | leads |
| LeadList | leadlists |
| LeadSource | leadsources |
| LeadTombstone | leadtombstones |
| WhatsAppTemplate | whatsapptemplates |
| SharedDocument | shareddocuments |

## Atlas merge steps

1. Take a full Atlas backup/snapshot of both databases first.
2. Keep Tasks and its database intact until Stashr is validated.
3. Merge the six collections above from Tasks into the Stashr database. Preserve BSON types and every original _id; do not convert ObjectIds to strings.
4. Use insert/upsert by _id. Do not drop or blindly replace a Stashr collection.
5. Preserve references exactly: Lead.sourceIds, Lead.originId, Lead.whatsappTemplateId, Lead.ownerId, LeadSource.ownerId, LeadSource.sharedWith, WhatsAppTemplate.createdBy, SharedDocument.createdBy.
6. Keep SharedDocument.url and WhatsAppTemplate.imageUrl exactly as stored. Cloudinary/Drive files stay in their original storage; only their Mongo metadata is merged.
7. After merge, open Stashr > Products > ShineOne Estate > Leads & IDs. Compare lead count, archived count, statuses, source/list names, WhatsApp templates and documents against Tasks.
8. Keep Tasks running until lead counts/history and document links are verified. Retain the backup until cutover is signed off.

## Compatibility details

- Imported ownerId fields can continue to reference old Tasks user documents. ShineOne CRM is admin-only and reads the same shared/global lead pool behavior as Tasks; it does not need to resolve those old accounts to display leads.
- New leads created from Stashr use the current Stashr admin _id.
- Lead stages/statuses, notes, follow-up data, WhatsApp sent state/history, SMS state/history and source references use the same field names as Tasks.
- Source/list metadata remains in the original LeadSource and LeadList collections.
- The current Stashr UI exposes Leads and a separate IDs section. Leads retain search, status/origin filters, paging, CSV import, add/edit, stage updates, call/WhatsApp actions, sent-history marking, archive/restore/delete, and SMS/WhatsApp history. Documents, WhatsApp-template management, and lead-source management are not shown in this UI. Their legacy collections and fields are retained for compatibility; this change does not delete their MongoDB data.
- Automatic Google Sheets polling and SMS device automation are not moved by this schema/UI structure. Keep the old Tasks service available if those automated workers are still required.
- Removing a document entry in Stashr removes only the Mongo library record. It does not delete the external Cloudinary or Drive file.

## ShineOne Estate IDs: public Google Drive folder

1. Create or choose a Google Drive folder for the IDs.
2. Set the folder's General access to **Anyone with the link — Viewer**. Keep it read-only.
3. Enable the Google Drive API in the Google Cloud project and create an API key.
4. Add `GOOGLE_DRIVE_API_KEY` to the Stashr server environment (Render or local `.env`). Restrict the key to the Google Drive API; do not add it to frontend variables.
5. Open Stashr > ShineOne Estate > Leads & IDs > IDs and paste the folder URL. Stashr reads names and file IDs through the public Drive API; no Google OAuth or personal account sign-in is required.
6. The IDs tab lists direct children, with copy/open actions. Use **Load more IDs** for further API pages.

The API key stays server-side. The folder URL is stored in the `shineidconfigs` collection. Existing `shareddocuments`, `whatsapptemplates`, and `leadsources` records are not deleted.
