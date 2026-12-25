-- Apply only after the verified gateway is deployed, so the live invite handler
-- does not lose access during the rollout. Existing definitions remain intact.
revoke execute on function public.grocery_prepare_share_signup(uuid,text),
  public.supreme_prepare_app_signup(uuid,text) from public,anon,authenticated;
