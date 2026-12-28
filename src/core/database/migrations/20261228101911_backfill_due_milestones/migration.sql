UPDATE "milestones" SET "auto_invoice_handled_at" = now() WHERE "invoice_trigger" = 'on_due_date' AND "due_on" < CURRENT_DATE AND "invoice_id" IS NULL AND "auto_invoice_handled_at" IS NULL;
