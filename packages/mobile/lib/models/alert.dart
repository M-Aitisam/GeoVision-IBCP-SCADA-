class Alert {
  const Alert({
    required this.id,
    required this.hazard,
    required this.severity,
    required this.district,
    required this.status,
    required this.read,
    this.province,
    this.reason,
    this.score,
    this.confidence,
    this.firstDetected,
    this.expiresAt,
  });

  final String id;
  final String hazard;
  final String severity;
  final String district;
  final String status;
  final bool read;
  final String? province;
  final String? reason;
  final double? score;
  final double? confidence;
  final DateTime? firstDetected;
  final DateTime? expiresAt;

  /// "heat_stress" -> "Heat stress"
  String get hazardLabel {
    final text = hazard.replaceAll('_', ' ');
    return text[0].toUpperCase() + text.substring(1);
  }

  factory Alert.fromJson(Map<String, dynamic> json) => Alert(
        id: json['alert_id'] as String,
        hazard: json['hazard'] as String,
        severity: json['severity'] as String,
        district: (json['district'] ?? json['region_name'] ?? json['region_id']) as String,
        status: json['status'] as String,
        read: json['read'] == true,
        province: json['province'] as String?,
        reason: json['reason'] as String?,
        score: (json['score'] as num?)?.toDouble(),
        confidence: (json['confidence'] as num?)?.toDouble(),
        firstDetected: DateTime.tryParse('${json['first_detected']}'),
        expiresAt: DateTime.tryParse('${json['expires_at']}'),
      );
}
