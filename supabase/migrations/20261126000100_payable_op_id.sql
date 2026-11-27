ALTER TABLE public.payable_payments ADD COLUMN op_id text;
CREATE UNIQUE INDEX payable_payments_op_id_uq ON public.payable_payments (op_id);
