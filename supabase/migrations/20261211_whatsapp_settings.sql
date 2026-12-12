-- WhatsApp de contacto (editable desde el panel admin)
alter table public.store_settings
  add column if not exists whatsapp_phone text not null default '',
  add column if not exists whatsapp_message text not null default 'Hola CuseSoft, necesito ayuda con mi compra';

notify pgrst, 'reload schema';
