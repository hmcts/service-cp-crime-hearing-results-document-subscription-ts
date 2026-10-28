-- POST /client-subscriptions with a new client id (token azp) on every request, since a client can
-- hold only one subscription. AUTH_MODE=OFF reads azp from the unverified token.
local b64chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'

local function base64url(data)
  return ((data:gsub('.', function(x)
    local r, b = '', x:byte()
    for i = 8, 1, -1 do r = r .. (b % 2 ^ i - b % 2 ^ (i - 1) > 0 and '1' or '0') end
    return r
  end) .. '0000'):gsub('%d%d%d?%d?%d?%d?', function(x)
    if #x < 6 then return '' end
    local c = 0
    for i = 1, 6 do c = c + (x:sub(i, i) == '1' and 2 ^ (6 - i) or 0) end
    return b64chars:sub(c + 1, c + 1)
  end))
end

local header = base64url('{"alg":"RS256","typ":"JWT"}')
local body = '{"notificationEndpoint":{"callbackUrl":"https://wiremock:8443/callback/bench"},'
  .. '"eventTypes":["PRISON_COURT_REGISTER_GENERATED"]}'
local counter = 0
local threads = 0
-- Unique per wrk run (start time) and per thread, so the warm-up and measured runs never reuse an id.
local run = os.time() % 0x7fffffff

function setup(thread)
  threads = threads + 1
  thread:set('id', threads)
end

request = function()
  counter = counter + 1
  local azp = string.format('%08x-%04x-4000-8000-%012x', run, id, counter)
  local token = header .. '.' .. base64url('{"azp":"' .. azp .. '","roles":["app.write"]}') .. '.c2ln'
  return wrk.format('POST', '/client-subscriptions', {
    ['Content-Type'] = 'application/json',
    ['Authorization'] = 'Bearer ' .. token,
  }, body)
end
