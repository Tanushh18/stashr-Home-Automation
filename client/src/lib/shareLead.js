/** The lead's details as a WhatsApp message to any chat you pick (forwarding a lead to a colleague or a client). */
export function shareLeadText(l) {
  const rows = [
    ["Name", l.name], ["Phone", l.phone], ["List", l.origin], ["Status", l.status || "New"], ["Category", l.category],
    ["Requirement", l.requirement], ["Budget", l.budget], ["Address", l.address], ["Plot", l.plot || l.plotInFarukhNagar], ["Notes", l.notes]
  ].filter(([, v]) => v && String(v).trim());
  return "*Lead*\n" + rows.map(([k, v]) => `${k}: ${String(v).trim()}`).join("\n");
}
export const shareLeadUrl = (l) => "https://wa.me/?text=" + encodeURIComponent(shareLeadText(l));
