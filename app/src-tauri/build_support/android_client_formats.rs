//! Rewrite one Tauri-generated asset entry, preserving the generated context.
use proc_macro2::{Delimiter, Group, TokenStream, TokenTree};
use std::str::FromStr;
const ERROR: &str = "ANDROID_CLIENT_FORMATS_CODEGEN_UNSUPPORTED";
fn ident(token: &TokenTree, name: &str) -> bool {
    matches!(token,TokenTree::Ident(i) if i==name)
}
fn punct(token: &TokenTree, ch: char) -> bool {
    matches!(token,TokenTree::Punct(p) if p.as_char()==ch)
}
fn literal(token: &TokenTree) -> bool {
    matches!(token,TokenTree::Literal(l) if l.to_string().starts_with('"') || l.to_string().starts_with("r\"") || l.to_string().starts_with("r#"))
}
fn include_path(group: &TokenTree) -> Result<String, &'static str> {
    let TokenTree::Group(group) = group else {
        return Err(ERROR);
    };
    let args: Vec<_> = group.stream().into_iter().collect();
    if group.delimiter() != Delimiter::Parenthesis || args.len() != 1 || !literal(&args[0]) {
        return Err(ERROR);
    }
    Ok(args[0].to_string())
}
fn rewrite_asset(group: &Group) -> Result<Group, &'static str> {
    let tokens: Vec<_> = group.stream().into_iter().collect();
    if group.delimiter() != Delimiter::Brace
        || tokens.len() != 13
        || !ident(&tokens[0], "const")
        || !ident(&tokens[1], "_")
        || !punct(&tokens[2], ':')
        || !punct(&tokens[3], '&')
        || !matches!(&tokens[4],TokenTree::Group(g) if g.delimiter()==Delimiter::Bracket && g.stream().to_string()=="u8")
        || !punct(&tokens[5], '=')
        || !ident(&tokens[6], "include_bytes")
        || !punct(&tokens[7], '!')
        || !punct(&tokens[9], ';')
        || !ident(&tokens[10], "include_bytes")
        || !punct(&tokens[11], '!')
    {
        return Err(ERROR);
    }
    include_path(&tokens[8])?;
    let output = include_path(&tokens[12])?;
    // This static is both the runtime map value and the bytes inspected in ELF.
    // Keeping the original input include preserves Cargo's source tracking.
    let mut replacement: TokenStream = tokens[..10].iter().cloned().collect();
    replacement.extend(TokenStream::from_str(&format!(r#"
        #[used]
        #[unsafe(link_section = ".bc_client_formats")]
        static BC_ANDROID_CLIENT_FORMATS: [u8; include_bytes!({output}).len()] = *include_bytes!({output});
        &BC_ANDROID_CLIENT_FORMATS
    "#)).map_err(|_|ERROR)?);
    let mut result = Group::new(Delimiter::Brace, replacement);
    result.set_span(group.span());
    Ok(result)
}
fn rewrite_map(group: &Group, count: &mut usize) -> Result<Group, &'static str> {
    let mut tokens: Vec<_> = group.stream().into_iter().collect();
    if group.delimiter() != Delimiter::Brace {
        return Err(ERROR);
    }
    let mut i = 0;
    while i < tokens.len() {
        if i + 3 >= tokens.len()
            || !literal(&tokens[i])
            || !punct(&tokens[i + 1], '=')
            || !punct(&tokens[i + 2], '>')
        {
            return Err(ERROR);
        }
        let TokenTree::Group(value) = &tokens[i + 3] else {
            return Err(ERROR);
        };
        // Tauri codegen normalizes embedded asset map keys to root paths.
        // Match the runtime entry exactly; basename/substring matches could
        // bind a different asset while leaving the served descriptor unbound.
        if matches!(&tokens[i],TokenTree::Literal(key) if key.to_string()=="\"/bc-client-formats.json\"")
        {
            *count += 1;
            tokens[i + 3] = TokenTree::Group(rewrite_asset(value)?);
        }
        i += 4;
        if i < tokens.len() {
            if !punct(&tokens[i], ',') {
                return Err(ERROR);
            }
            i += 1;
        }
    }
    let mut result = Group::new(group.delimiter(), tokens.into_iter().collect());
    result.set_span(group.span());
    Ok(result)
}
fn rewrite_constructor(group: &Group, count: &mut usize) -> Result<Group, &'static str> {
    let mut tokens: Vec<_> = group.stream().into_iter().collect();
    if group.delimiter() != Delimiter::Parenthesis
        || tokens.len() < 4
        || !ident(&tokens[0], "phf_map")
        || !punct(&tokens[1], '!')
        || !punct(&tokens[3], ',')
    {
        return Err(ERROR);
    }
    let TokenTree::Group(map) = &tokens[2] else {
        return Err(ERROR);
    };
    tokens[2] = TokenTree::Group(rewrite_map(map, count)?);
    // phf_map borrows its generated entry array for 'static. A value that
    // references our named static cannot rely on temporary promotion in an
    // ordinary expression; explicit const initialization gives that array its
    // required lifetime while retaining the exact static-backed asset value.
    let map: TokenStream = tokens[..3].iter().cloned().collect();
    let bound = TokenStream::from_str(&format!(r#"{{
        const BC_ANDROID_EMBEDDED_ASSET_MAP: phf::Map<&'static str, &'static [u8]> = {map};
        BC_ANDROID_EMBEDDED_ASSET_MAP
    }}"#)).map_err(|_| ERROR)?;
    tokens.splice(..3, bound);
    let mut result = Group::new(group.delimiter(), tokens.into_iter().collect());
    result.set_span(group.span());
    Ok(result)
}
fn walk(stream: TokenStream, count: &mut usize) -> Result<TokenStream, &'static str> {
    let mut tokens: Vec<_> = stream.into_iter().collect();
    let mut i = 0;
    while i < tokens.len() {
        if i + 4 < tokens.len()
            && ident(&tokens[i], "EmbeddedAssets")
            && punct(&tokens[i + 1], ':')
            && punct(&tokens[i + 2], ':')
            && ident(&tokens[i + 3], "new")
        {
            let TokenTree::Group(args) = &tokens[i + 4] else {
                return Err(ERROR);
            };
            tokens[i + 4] = TokenTree::Group(rewrite_constructor(args, count)?);
            i += 5;
            continue;
        }
        if let TokenTree::Group(group) = &tokens[i] {
            let mut replacement = Group::new(group.delimiter(), walk(group.stream(), count)?);
            replacement.set_span(group.span());
            tokens[i] = TokenTree::Group(replacement);
        }
        i += 1;
    }
    Ok(tokens.into_iter().collect())
}
pub fn rewrite_context(source: &str) -> Result<String, &'static str> {
    let tokens = TokenStream::from_str(source).map_err(|_| ERROR)?;
    let mut count = 0;
    let result = walk(tokens, &mut count)?;
    if count != 1 {
        return Err(ERROR);
    }
    Ok(result.to_string())
}
