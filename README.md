# Ridian

Ridian reviews Bitbucket pull requests inside Jira. It compares a change with its Jira issue, traces
what else the change can break, checks which tests cover it, and looks for ways a payment or sign-in
change could be abused. It then gives a risk score from 0 to 100 and shows how it got there.

Ridian only reads. It cannot approve, merge or change a pull request, and it never runs your code.

![Home](docs/screenshots/home-light.jpg)

The menu has four items: **Home** lists every open pull request with the riskiest first, **Pull requests**
also shows merged and declined ones, **History** keeps the reports, and **Settings** is for Jira admins. Press
Ctrl K (⌘ K on a Mac) to search or to paste a Bitbucket link. Ridian follows your Jira theme, and the button
at the top switches between light and dark.

## Try it on your computer first

This needs Node 22.23.4 or later (or 24.22.1 or later) and git. It uses the two demo repositories in
`demo/`, so no Atlassian account is needed.

```
npm run setup
npm run build
npm run preview
```

Open http://localhost:4173. Add `?dark` to start as if Jira used its dark theme.
The AI review only works in the deployed app, so the preview shows the results of the fixed rules.

## Deploy it

1. Install the Forge command line: `npm install -g @forge/cli`
2. At https://id.atlassian.com/manage-profile/security/api-tokens choose **Create API token with scopes**,
   pick **Forge**, then run `forge login` and paste the token there.
3. In this folder, run `npm run setup`.
4. Run `forge register`. It replaces the placeholder app ID in `manifest.yml` with your own.
5. Run `npm run deploy`.
6. Run `forge install`, choose **Jira**, and enter your site. For a temporary site, use `forge install --demo-site`.

### Connect Bitbucket

A Forge app cannot hold Jira and Bitbucket permissions at the same time. Ridian is therefore installed
in Jira, and reads Bitbucket with a token that a Jira admin saves once.

1. At the same address as above, create another token with scopes. Pick **Bitbucket**, and select
   `read:repository:bitbucket`, `read:pullrequest:bitbucket` and `read:pipeline:bitbucket`.
2. Open Ridian and choose **Settings**. The same page is in Jira under **Settings > Apps > Ridian settings**.
3. Enter the workspace ID and the token, then choose **Test and save**.

The token goes into Forge's encrypted storage. It is never sent to the browser.

### Turn on the AI review

The AI review uses the Claude models that Atlassian hosts for Forge apps, so there is no AI key to manage.
The app owner pays for usage, and there is no free allowance, so set up billing for the app in the
Atlassian developer console. Check the current prices there first. Without billing, or with AI turned off in the settings,
Ridian still runs every other check and says in the report that the AI part is missing.

Atlassian limits what an app without billing can spend each hour. A report that hits the limit is finished
without AI.

## Load the demo into your own account

`demo/setup-demo.mjs` creates the demo issues, two private repositories and eight pull requests.
It prints its plan and writes nothing until you add `--yes`.

| Variable | Value |
|---|---|
| `ATLASSIAN_EMAIL` | The email of your Atlassian account |
| `JIRA_SITE` | Such as `your-name.atlassian.net` |
| `JIRA_API_TOKEN` | An API token without scopes |
| `JIRA_PROJECT` | The key of an existing Jira project |
| `BITBUCKET_WORKSPACE`, `BITBUCKET_PROJECT` | Workspace ID and the key of a project in it |
| `BITBUCKET_API_TOKEN` | A token with the three scopes above, plus `admin:repository:bitbucket`, `write:repository:bitbucket` and `write:pullrequest:bitbucket` |
| `DEMO_REPOS` | Optional. One repository name, to create only that one |

```
node demo/setup-demo.mjs
node demo/setup-demo.mjs --yes
```

Use a separate token for this script and delete it afterwards. Jira picks its own issue numbers, so your
issues may not be called UPI-101. The script puts the real keys into the branches and pull requests.

[docs/demo.md](docs/demo.md) has a script for presenting it.

## What it cannot do

- It parses Python only. Other languages get a text review from the AI, with no dependency, test or
  financial threat analysis.
- Home reads the 12 most recently updated repositories, and says so when there are more. Choose any other
  repository under **Pull requests**.
- It reads up to 400 files and 8 MB from each repository. A report says when something was left out.
- Links between modules come from reading the code. Calls made through names built at runtime are missed.
- Controls are found by the names of functions and by the conditions in the code. A check with an unusual name can be missed. A
  check in another service cannot be seen. Such findings are marked "Needs checking".
- The financial operation, too, is recognised by names such as `confirm_payment`.
- Anyone who can open Ridian on the Jira site can read its reports. Text based on a Jira issue is hidden
  from people who cannot open that issue. Limit the repositories in the settings if you need to.

## If something goes wrong

| What you see | What to do |
|---|---|
| Bitbucket rejected the token | Create a new token with the three read scopes and save it again |
| Ridian is not set up to read a repository | Add its name to the list in the settings |
| No Jira issue is linked | Put the issue key in the branch name, title or description |
| The AI model could not be reached | Check Forge LLM access and billing for the app |
| Not sure whether tests ran | Publish JUnit results from Bitbucket Pipelines. The demo repositories show how |
| Something else | Run `forge logs` |

## Working on the code

```
npm run typecheck
npm test
npm run test:python   # compares the parser with Python's own. Needs pytest
forge tunnel          # runs your local code against the installed app
```

[docs/architecture.md](docs/architecture.md) explains how it is built and how the score works.

`npm audit` reports five high-severity issues in the user interface packages. All of them come in through
Atlassian's own `@forge/bridge` package. The backend has none.
