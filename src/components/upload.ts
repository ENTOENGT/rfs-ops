import { api } from './api';

/** Upload a file to this shipment's documents; returns the new document's id. */
export async function uploadToShipment(fileId: string, file: File, docType: string, description?: string): Promise<string> {
  const mime = file.type || (file.name.toLowerCase().endsWith('.msg') ? 'application/vnd.ms-outlook' : file.name.toLowerCase().endsWith('.eml') ? 'message/rfc822' : '');
  const r = await api(`/api/job-files/${fileId}`, { body: { action: 'upload-url', file_name: file.name, mime_type: mime, size: file.size, doc_type: docType, description } });
  const put = await fetch(r.upload.url, { method: 'PUT', headers: r.upload.headers, body: file });
  if (!put.ok) throw new Error(put.status === 400 || put.status === 415 ? 'The file store refused this type of file. Ask the admin to allow it (database update 021).' : 'The upload did not finish. Please try again.');
  const done = await api(`/api/job-files/${fileId}`, { body: { action: 'upload-confirm', ticket: r.ticket } });
  return done.uploaded_document_id;
}
