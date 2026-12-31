# Choosing a Friday show on a phone

![Duder asks which Friday show to promote and offers Cedar Hall at 7 PM and River Room at 10 PM, both in Central time](friday-show-choice-390x844.png)

The [Playwright test](../../../apps/web/e2e/friday-show-choice.spec.ts) captures this 390×844 view before the musician chooses a show. Both sets fall on Friday in Chicago and Saturday on the phone in Tokyo. The Saturday matinee at Maple Theatre stays out of the choices.

At this point the only campaign-related request is the question to Duder. After the musician selects River Room, the test checks that the Instagram draft names River Room and excludes Cedar Hall.
