# Weekly Digest

A workflow example covering sequences, control flow, parallel and try/catch.

@config
model: anthropic/claude-sonnet-4.6
retry: 2
@endconfig

@parallel
@prompt('Search News')
Find news about $topic:string:required using %web_fetch
@endprompt

@prompt('Search Papers')
Find academic papers about $topic
@endprompt
@endparallel

@prompt('Synthesize')
Merge $search_news and $search_papers into a digest.
@endprompt

@if($synthesize === '')
@prompt('Fallback')
Explain that nothing was found for $topic this week.
@endprompt
@endif

@try
@prompt('Send Digest')
Email $synthesize to $user_email:string:email:required using %email
@endprompt
@catch
@prompt('Report Failure')
Log $error for the on-call engineer.
@endprompt
@endtry
