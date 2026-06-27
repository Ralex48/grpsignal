grant usage on schema public to anon, authenticated, service_role;

grant select, insert, update, delete
on public.profiles,
   public.sandbox_requests,
   public.entitlements,
   public.licenses,
   public.subscriptions,
   public.payment_events,
   public.license_activations
to service_role;

grant select on public.profiles to authenticated;
grant select, insert on public.sandbox_requests to authenticated;
grant select on public.entitlements to authenticated;
grant select on public.licenses to authenticated;
grant select on public.subscriptions to authenticated;
grant select on public.license_activations to authenticated;
