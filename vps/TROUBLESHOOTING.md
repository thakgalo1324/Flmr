# Kanairy: what the app says, what it means, what to do

## The new rule: you log in ONCE, in the app, and never on the VPS

1. Enter your broker login in the app and tap **Save login**.
2. The server starts your private MT5, signs in, checks the account and keeps it signed in.
3. If something goes wrong **for a temporary reason**, the server tries again by itself (it waits 30 s, 1 min, 2 min, 4 min, then every 5 min, for as long as it takes). You do not tap anything.
4. If MT5 closes, crashes or stops sending data, the server starts it again by itself.
5. It only stops and asks you when your **broker says no** (wrong login, wrong password, wrong server, read-only password). Then fix the login in the app and tap **Save login** once.

Only one account starts MT5 at a time, so a small server is never overloaded by several accounts starting together.

## Messages

| The app says | What it means | What you do |
| --- | --- | --- |
| Your broker did not accept the sign-in… | The broker refused the login twice in a row. | Check the login number, the **main** password (not the investor one), and the exact server name (for example `JustMarkets-Demo`; capital letters do not matter). Tap **Save login**. |
| …does not permit expert trading… | You used the investor (read-only) password. | Use the main password. |
| MT5 connected to a different server than the one you saved | The server name does not match your account. | Copy the server name exactly from your broker's email or from MT5 (File, Open an Account). |
| MT5 could not reach your broker yet… keeps trying by itself | The VPS could not connect to the broker's servers. | Nothing. If it lasts more than 10 minutes, check that the VPS has internet and that the broker is not in maintenance. |
| The server is short of memory… | The VPS has too little free memory, so MT5 starts slowly. | Run `fix-everything.bat` (offers to close other MT5 windows). Best fix: a server with 4 GB or more. |
| Your broker accepted the login, but the server cannot read MT5 yet… | MT5 is signed in but the Python reader is not answering. The server restarts the reader, then MT5, by itself. | Nothing at first. If it never clears, run `fix-everything.bat` (updates the reader and stops antivirus slowing MT5). |
| MT5 is installing an update… | MT5 updates itself on start. | Wait a few minutes. |
| MT5 closed while starting… | MT5 crashed or was closed. The server starts it again. | Nothing. |
| …needs to run fix-everything.bat once | The Python reader package is missing. | On the VPS, right-click `fix-everything.bat`, **Run as administrator**. |
| Server offline | The phone cannot reach the VPS. | See "Ports" below, and check that `start-kanairy.bat` is running on the VPS. |

## Ports

The phone only needs **TCP 8766** to the VPS. Open it in **both** places:

- Windows Firewall on the VPS (`start-kanairy.bat` and `fix-everything.bat` do this).
- The cloud provider's firewall: for AWS, the instance's **Security Group** needs an inbound rule: Custom TCP, port 8766, source `0.0.0.0/0`.

Do not open any other port. Worker ports (9101 and up) and the MT5 helper addresses stay on the VPS itself.

## After you receive a new server update

1. Stop `start-kanairy.bat` (close its window).
2. Replace the `vps` folder with the new one. Leave `C:\ProgramData\Kanairy` alone (your codes and saved logins live there).
3. Right-click `fix-everything.bat`, **Run as administrator**, wait for "Report saved".
4. Double-click `start-kanairy.bat`.
5. Rebuild and install the app if the update included app changes.

## Where to look when something is still wrong

- `vps\data\doctor-report.txt` (written by `fix-everything.bat` and `node doctor.js`): memory, MT5 build, what the broker said, leftover update folders, and what each account is doing now.
- `check-mt5.bat`: free memory and running MT5 / Python processes.
- MT5's own journal for an account: `C:\ProgramData\Kanairy\mt5\<account>\Logs\<date>.log`. A line with `authorized on` means the broker accepted the login. A line with `authorization ... failed` says why not.

## What cannot be fixed by software

- GoldGrid is an MT5 program (`.ex5`). It needs a real MT5 terminal on the VPS to run, so the VPS cannot be removed.
- A VPS that is too small for MT5 is slow whatever the software does. Rule of thumb: 2 GB plus 0.5 GB for each account, with 2 vCPUs.
