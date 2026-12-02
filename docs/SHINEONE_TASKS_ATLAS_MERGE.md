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
7. After merge, open Stashr > Products > ShineOne Estate > Leads & documents. Compare lead count, archived count, statuses, source/list names, WhatsApp templates and documents against Tasks.
8. Keep Tasks running until lead counts/history and document links are verified. Retain the backup until cutover is signed off.

## Compatibility details

- Imported ownerId fields can continue to reference old Tasks user documents. ShineOne CRM is admin-only and reads the same shared/global lead pool behavior as Tasks; it does not need to resolve those old accounts to display leads.
- New leads created from Stashr use the current Stashr admin _id.
- Lead stages/statuses, notes, follow-up data, WhatsApp sent state/history, SMS state/history and source references use the same field names as Tasks.
- Source/list metadata remains in the original LeadSource and LeadList collections.
- The UI supports lead search, status and origin/source filters, paging, CSV import, add/edit, stage updates, WhatsApp send links and sent-history marking, archive/restore/delete, SMS/WhatsApp history viewing, template management, source/list management, and shared document links.
- Automatic Google Sheets polling and SMS device automation are not moved by this schema/UI structure. Keep the old Tasks service available if those automated workers are still required.
- Removing a document entry in Stashr removes only the Mongo library record. It does not delete the external Cloudinary or Drive file.