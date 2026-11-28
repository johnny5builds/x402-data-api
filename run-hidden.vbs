Set sh = CreateObject("WScript.Shell")
sh.CurrentDirectory = "C:\Users\Frank\freelance-ops\x402-api"
sh.Run "cmd /c node --env-file=.env server.mjs >> logs\api.log 2>&1", 0, False
