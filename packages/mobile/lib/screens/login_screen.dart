import 'dart:convert';
import 'dart:math';

import 'package:material_ui/material_ui.dart';
import 'package:flutter_svg/flutter_svg.dart';

import '../api/auth_api.dart';
import '../api/dio_client.dart';

/// The SVG text of the captcha's data URI.
///
/// The server slants each letter with skewX(degrees). flutter_svg reads that
/// number as radians and the code comes out unreadable, so the slant is written
/// as the matrix it stands for.
String captchaSvg(String dataUri) => utf8.decode(base64Decode(dataUri.split(',').last)).replaceAllMapped(
      RegExp(r'skewX\(\s*(-?[\d.]+)\s*\)'),
      (m) => 'matrix(1 0 ${tan(double.parse(m[1]!) * pi / 180).toStringAsFixed(5)} 1 0 0)',
    );

class LoginScreen extends StatefulWidget {
  const LoginScreen({super.key, required this.onLoggedIn});

  final VoidCallback onLoggedIn;

  @override
  State<LoginScreen> createState() => _LoginScreenState();
}

class _LoginScreenState extends State<LoginScreen> {
  final _form = GlobalKey<FormState>();
  final _username = TextEditingController();
  final _password = TextEditingController();
  final _answer = TextEditingController();
  Captcha? _captcha;
  String? _error;
  bool _hidePassword = true;
  bool _busy = false;

  @override
  void initState() {
    super.initState();
    _loadCaptcha();
  }

  @override
  void dispose() {
    _username.dispose();
    _password.dispose();
    _answer.dispose();
    super.dispose();
  }

  Future<void> _loadCaptcha() async {
    setState(() => _captcha = null);
    _answer.clear();
    try {
      final captcha = await AuthApi.captcha();
      if (mounted) setState(() => _captcha = captcha);
    } catch (e) {
      if (mounted) setState(() => _error = errorMessage(e));
    }
  }

  Future<void> _login() async {
    if (_busy || _captcha == null || !_form.currentState!.validate()) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await AuthApi.login(
        username: _username.text.trim(),
        password: _password.text,
        captchaId: _captcha!.id,
        captchaAnswer: _answer.text.trim(),
      );
      if (mounted) widget.onLoggedIn();
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _busy = false;
        _error = errorMessage(e);
      });
      await _loadCaptcha(); // each code works once
    }
  }

  static String? _required(String? value) => (value ?? '').trim().isEmpty ? 'Required' : null;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    const gap = SizedBox(height: 16);
    return Scaffold(
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(24),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 420),
              child: Form(
                key: _form,
                child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                  Icon(Icons.eco, size: 56, color: theme.colorScheme.primary),
                  const SizedBox(height: 8),
                  Text('GeoVision Field Officer', style: theme.textTheme.headlineSmall, textAlign: TextAlign.center),
                  const SizedBox(height: 32),
                  if (_error != null) ...[
                    Text(_error!, style: TextStyle(color: theme.colorScheme.error), textAlign: TextAlign.center),
                    gap,
                  ],
                  TextFormField(
                    controller: _username,
                    decoration: const InputDecoration(labelText: 'Username', border: OutlineInputBorder()),
                    autocorrect: false,
                    textInputAction: TextInputAction.next,
                    validator: _required,
                  ),
                  gap,
                  TextFormField(
                    controller: _password,
                    obscureText: _hidePassword,
                    decoration: InputDecoration(
                      labelText: 'Password',
                      border: const OutlineInputBorder(),
                      suffixIcon: IconButton(
                        tooltip: _hidePassword ? 'Show password' : 'Hide password',
                        icon: Icon(_hidePassword ? Icons.visibility_outlined : Icons.visibility_off_outlined),
                        onPressed: () => setState(() => _hidePassword = !_hidePassword),
                      ),
                    ),
                    textInputAction: TextInputAction.next,
                    validator: _required,
                  ),
                  gap,
                  Row(children: [
                    Expanded(
                      child: SizedBox(
                        height: 80,
                        child: _captcha == null
                            ? Center(child: _error == null || _busy ? const CircularProgressIndicator() : const Text('No captcha. Tap refresh.'))
                            : SvgPicture.string(captchaSvg(_captcha!.image), semanticsLabel: 'Captcha image'),
                      ),
                    ),
                    IconButton(tooltip: 'New captcha', onPressed: _busy ? null : _loadCaptcha, icon: const Icon(Icons.refresh)),
                  ]),
                  const SizedBox(height: 8),
                  TextFormField(
                    controller: _answer,
                    decoration: const InputDecoration(labelText: 'Code in the image', border: OutlineInputBorder()),
                    textCapitalization: TextCapitalization.characters,
                    autocorrect: false,
                    enableSuggestions: false,
                    onFieldSubmitted: (_) => _login(),
                    validator: _required,
                  ),
                  const SizedBox(height: 24),
                  FilledButton(
                    onPressed: _busy || _captcha == null ? null : _login,
                    child: Padding(padding: const EdgeInsets.all(12), child: Text(_busy ? 'Logging in' : 'Log in')),
                  ),
                ]),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
