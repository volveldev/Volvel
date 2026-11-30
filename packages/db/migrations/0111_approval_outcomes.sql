-- An approval leaves by one of three outcomes, `approved`, `refused` and `timed_out`, each an edge
-- out of it as a branch's case is (#145, decision 0009 (5)). Before, a refusal and a timeout both
-- failed the step, and only an `error` edge could take them.
--
-- A stored flow is rewritten as `upgradeFlowBody` in @volvel/manifest does it, which is the
-- definition: an edge out of an approval that says nothing becomes `approved`, and an `error` edge
-- out of one becomes two edges to the same step, `refused` and `timed_out`, since it stood for
-- both. An approval with no error edge gets none. An approval of which any edge already names
-- an outcome is already in the new shape and is left as it is. Only a flow with an approval is touched, and a
-- flow already in the new shape comes out the same, so this can be run twice. Bundles in storage
-- are not rewritten here: the control plane upgrades a bundle each time it reads one.
--
-- `resource_draft.body` is `json` and keeps its text so that a draft's steps stay in the order its
-- author gave them (0022). The rewrite below works on `json`, replaces only `edges`, and writes
-- each changed edge with its keys in the order `from`, `to`, `output`; nothing else of the draft
-- changes. The tables of `jsonb` take the same function through `json`.
create function pg_temp.upgrade_approval_edges(body json) returns json
language sql as $$
  select json_object_agg(
    k.key,
    case when k.key = 'edges' then (
      select coalesce(json_agg(u.e order by t.ord, u.sub), '[]'::json)
      from json_array_elements(k.value) with ordinality as t(edge, ord)
      cross join lateral unnest(
        case
          when body->'nodes'->(t.edge->>'from')->>'type' = 'approval'
            and not exists (
              select 1 from json_array_elements(k.value) as other
              where other.value->>'from' = t.edge->>'from' and other.value->'output' is not null
            )
            and coalesce((t.edge->>'error')::boolean, false)
            then array[
              json_build_object('from', t.edge->'from', 'to', t.edge->'to', 'output', 'refused'),
              json_build_object('from', t.edge->'from', 'to', t.edge->'to', 'output', 'timed_out')
            ]
          when body->'nodes'->(t.edge->>'from')->>'type' = 'approval'
            and not exists (
              select 1 from json_array_elements(k.value) as other
              where other.value->>'from' = t.edge->>'from' and other.value->'output' is not null
            )
            and t.edge->'output' is null
            then array[
              json_build_object('from', t.edge->'from', 'to', t.edge->'to', 'output', 'approved')
            ]
          else array[t.edge]
        end
      ) with ordinality as u(e, sub)
    ) else k.value end
    order by k.ord
  )
  from json_each(body) with ordinality as k(key, value, ord)
$$;

-- Whether a flow body has an approval step.
create function pg_temp.has_approval(body json) returns boolean
language sql as $$
  select exists (
    select 1 from json_each(body->'nodes') as n where n.value->>'type' = 'approval'
  )
$$;

update resource
set body = pg_temp.upgrade_approval_edges(body::json)::jsonb
where kind = 'flow' and jsonb_typeof(body->'nodes') = 'object' and jsonb_typeof(body->'edges') = 'array'
  and pg_temp.has_approval(body::json);

update resource_version
set body = pg_temp.upgrade_approval_edges(body::json)::jsonb
where kind = 'flow' and body is not null
  and jsonb_typeof(body->'nodes') = 'object' and jsonb_typeof(body->'edges') = 'array'
  and pg_temp.has_approval(body::json);

update resource_draft_history
set body = pg_temp.upgrade_approval_edges(body::json)::jsonb
where kind = 'flow' and jsonb_typeof(body->'nodes') = 'object' and jsonb_typeof(body->'edges') = 'array'
  and pg_temp.has_approval(body::json);

update resource_draft
set body = pg_temp.upgrade_approval_edges(body)
where kind = 'flow' and not deleted
  and json_typeof(body->'nodes') = 'object' and json_typeof(body->'edges') = 'array'
  and pg_temp.has_approval(body);

-- What each approval that was decided or timed out before this ended as, so that a list of
-- decisions reads it as it reads a new one. An approval step is one whose `detail` has a `title`
-- (0076). One that waits is not touched. A refusal failed the step with "Rejected", and a timeout
-- with "Nobody decided"; a step that failed for another reason has neither and is left.
update step_run
set output_name = 'approved'
where detail ? 'title' and status = 'succeeded' and output_name is null;

update step_run
set output_name = 'refused'
where detail ? 'title' and status = 'failed' and output_name is null
  and error->>'message' like 'Rejected%';

update step_run
set output_name = 'timed_out'
where detail ? 'title' and status = 'failed' and output_name is null
  and error->>'message' like 'Nobody decided%';
