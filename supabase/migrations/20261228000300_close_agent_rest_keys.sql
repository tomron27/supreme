begin;

-- Agents connect only through OAuth at /api/mcp now. These functions existed
-- for the closed REST path: they turned a share link or a setup link into an
-- agent key over HTTP. Nothing calls them, so they go rather than sit there as
-- a second, undocumented way to mint access.
revoke all on function supreme_gateway.redeem_share_link(uuid) from supreme_api_gateway;
revoke all on function supreme_gateway.redeem_agent_setup(bytea) from supreme_api_gateway;
revoke all on function public.supreme_create_agent_connection_for_role(uuid,text,text) from authenticated;
drop function supreme_gateway.redeem_share_link(uuid);
drop function supreme_gateway.redeem_agent_setup(bytea);
drop function public.supreme_create_agent_connection_for_role(uuid,text,text);
drop function public.supreme_create_agent_connection(uuid,text,boolean,boolean,boolean,boolean);
drop function public.supreme_issue_agent_setup(uuid);

commit;
