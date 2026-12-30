-- Files on jobs, clients and notes may be .csv, .doc/.docx, .pdf, .txt, .ppt/.pptx, .mp4, .jpeg, .png, .gif, .webp,
-- .avif and .aac, .mp3 or .wav audio, up to 500 MB each. Excel workbooks are included because the files filter offers
-- them. Until now the API allowed JPEG, PNG, WebP and PDF up to 20 MiB; every stored file fits the new rules.

ALTER TABLE "Attachment" DROP CONSTRAINT "Attachment_size_check";
ALTER TABLE "Attachment" ADD CONSTRAINT "Attachment_size_check" CHECK ("size" > 0 AND "size" <= 500000000);
ALTER TABLE "Attachment" ADD CONSTRAINT "Attachment_content_type_check" CHECK ("contentType" IN (
  'image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/avif',
  'application/pdf', 'text/csv', 'text/plain',
  'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-powerpoint', 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'video/mp4', 'audio/aac', 'audio/mpeg', 'audio/wav'
));
