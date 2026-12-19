-- The instant audits are here (step 10), so the two plans that begin with one open up (S07-03): the
-- Free plan, which has three audits a month and nothing else, can be chosen at sign-up, and the trial
-- says what it starts with (F8-01).

update public.plans set self_serve = true where id = 'free';

update public.plans
set blurb = 'No card. One project. It starts with an audit of a domain you choose.',
    features = array['1 instant audit', '1 project', '25 weekly prompts']
where id = 'trial';
