-- Whether the input kept of an action the assistant proposed differs from the call the model
-- made: a value in the call was masked where it is kept. The real value is not kept, so such an
-- action is not done with the mask in its place. Actions kept before this column held their call
-- as the model made it.
alter table assistant_action add column masked boolean not null default false;
comment on column assistant_action.masked is
  'The kept input differs from the call the model made: a value in it was masked, and the action is not done with the mask in its place.';
