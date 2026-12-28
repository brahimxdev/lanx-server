UPDATE "milestones" SET "auto_invoice_handled_at" = now() WHERE "status" = 'completed' AND "invoice_trigger" = 'on_completion' AND "invoice_id" IS NULL AND "auto_invoice_handled_at" IS NULL;
